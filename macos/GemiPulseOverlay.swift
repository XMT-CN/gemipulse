import AppKit
import Darwin
import Foundation
import WebKit

private enum DefaultsKey {
    static let petOriginX = "GemiPulseOriginX"
    static let petOriginY = "GemiPulseOriginY"
}

private enum LayoutConst {
    static let petBaseWidth: CGFloat = 340
    static let petCollapsedBaseHeight: CGFloat = 250
    static let petExpandedWidth: CGFloat = 360
    static let petDefaultPopoverHeight: CGFloat = 515
    static let petMinHeight: CGFloat = 220
    static let petMargin: CGFloat = 24
    static let edgeSnapThreshold: CGFloat = 18
    static let dragThreshold: CGFloat = 5
    static let throwSpeedThreshold: CGFloat = 240
    static let maxThrowSpeed: CGFloat = 2500
    static let gravity: CGFloat = -2150
    static let modalWidth: CGFloat = 980
    static let modalHeight: CGFloat = 680
}

@MainActor
final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: (any WKScriptMessageHandler)?

    init(target: any WKScriptMessageHandler) {
        self.target = target
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

final class DraggablePetPanel: NSPanel {
    var isPopoverExpanded = false
    var onMouseDown: (() -> Void)?
    var onDragPhaseChanged: ((String) -> Void)?
    var onDragVelocity: ((CGFloat, CGFloat) -> Void)?
    var onDragReleased: ((NSPoint, CGFloat, CGFloat) -> Void)?
    var clampAndSnapOrigin: ((NSPoint, NSSize, Bool) -> NSPoint)?

    private(set) var isNativeDragging = false
    private var trackingMouseDown = false
    private var dragStartMouseScreen: NSPoint = .zero
    private var dragStartWindowOrigin: NSPoint = .zero
    private var dragSamples: [(pt: NSPoint, time: TimeInterval)] = []

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    private func recordDragSample(_ pt: NSPoint, at now: TimeInterval) {
        dragSamples.append((pt: pt, time: now))
        let cutoff = now - 0.13
        while dragSamples.count > 2 && dragSamples[0].time < cutoff {
            dragSamples.removeFirst()
        }
    }

    private func computeReleaseVelocity(at now: TimeInterval, current: NSPoint) -> (vx: CGFloat, vy: CGFloat) {
        guard let anchor = dragSamples.first(where: { now - $0.time <= 0.11 && now - $0.time >= 0.016 }) ?? dragSamples.first else {
            return (0, 0)
        }
        let dt = now - anchor.time
        guard dt >= 0.008 && dt <= 0.18 else { return (0, 0) }
        let vx = (current.x - anchor.pt.x) / CGFloat(dt)
        let vy = (current.y - anchor.pt.y) / CGFloat(dt)
        return (vx, vy)
    }

    override func sendEvent(_ event: NSEvent) {
        if isPopoverExpanded {
            if trackingMouseDown || isNativeDragging {
                trackingMouseDown = false
                dragSamples.removeAll()
                if isNativeDragging {
                    isNativeDragging = false
                    onDragPhaseChanged?("end")
                }
            }
            super.sendEvent(event)
            return
        }

        switch event.type {
        case .leftMouseDown:
            onMouseDown?()
            trackingMouseDown = true
            isNativeDragging = false
            let mouse = NSEvent.mouseLocation
            let now = ProcessInfo.processInfo.systemUptime
            dragStartMouseScreen = mouse
            dragStartWindowOrigin = frame.origin
            dragSamples = [(pt: mouse, time: now)]
            super.sendEvent(event)

        case .leftMouseDragged:
            guard trackingMouseDown else {
                super.sendEvent(event)
                return
            }
            let currentMouse = NSEvent.mouseLocation
            let now = ProcessInfo.processInfo.systemUptime
            let prevSample = dragSamples.last
            recordDragSample(currentMouse, at: now)

            let dx = currentMouse.x - dragStartMouseScreen.x
            let dy = currentMouse.y - dragStartMouseScreen.y
            if !isNativeDragging && hypot(dx, dy) >= LayoutConst.dragThreshold {
                isNativeDragging = true
                onDragPhaseChanged?("start")
            }
            if isNativeDragging {
                if let prev = prevSample {
                    let dt = max(0.006, now - prev.time)
                    let instVx = (currentMouse.x - prev.pt.x) / CGFloat(dt)
                    let instVy = (currentMouse.y - prev.pt.y) / CGFloat(dt)
                    onDragVelocity?(instVx, instVy)
                }
                var nextOrigin = NSPoint(x: dragStartWindowOrigin.x + dx, y: dragStartWindowOrigin.y + dy)
                if let clamp = clampAndSnapOrigin {
                    nextOrigin = clamp(nextOrigin, frame.size, false)
                }
                setFrameOrigin(nextOrigin)
                return
            }
            super.sendEvent(event)

        case .leftMouseUp:
            if trackingMouseDown {
                trackingMouseDown = false
                if isNativeDragging {
                    isNativeDragging = false
                    let currentMouse = NSEvent.mouseLocation
                    let now = ProcessInfo.processInfo.systemUptime
                    recordDragSample(currentMouse, at: now)
                    let (vx, vy) = computeReleaseVelocity(at: now, current: currentMouse)
                    dragSamples.removeAll()
                    onDragReleased?(frame.origin, vx, vy)
                    return
                }
                dragSamples.removeAll()
            }
            super.sendEvent(event)

        default:
            super.sendEvent(event)
        }
    }
}

final class ModalWindow: NSWindow {
    var onEscapePressed: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func cancelOperation(_ sender: Any?) {
        onEscapePressed?()
    }
}

@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var statusItem: NSStatusItem!
    private var petPanel: DraggablePetPanel!
    private var petWebView: WKWebView!
    private var modalWindow: ModalWindow!
    private var modalWebView: WKWebView!

    private var serverProcess: Process?
    private var stdoutPipe: Pipe?
    private var stderrPipe: Pipe?
    private var stdoutBuffer = Data()
    private var serverBaseURL: URL?
    private var sidecarServerURL: URL?
    private var sidecarToken: String = ""
    private var parentPid: pid_t = 0
    private var parentProcessSource: DispatchSourceProcess?
    private var parentWatchdogTimer: Timer?
    private var isTerminating = false
    private var isSidecarAttached: Bool { sidecarServerURL != nil }
    private var lockfileURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".gemini/config/gemipulse/overlay.pid")
    }

    private var isPetLoaded = false
    private var isModalLoaded = false
    private var pendingModalTarget: (view: String, model: String?, subview: String?)?
    private var keyMonitor: Any?
    private var globalMouseMonitor: Any?
    private var localMouseMonitor: Any?
    private var sigtermSource: DispatchSourceSignal?
    private var sigintSource: DispatchSourceSignal?

    // Power / Sleep / Occlusion Guardrail state
    private var isScreenSleeping = false
    private var isPetPanelOccluded = false
    private var lastSuspendedSent: Bool?

    // Click-through & Desktop Cursor Gaze state
    private var jsHitRects: [NSRect] = []
    private var jsViewportHeight: CGFloat = 0
    private var lastCursorEvalTime: TimeInterval = 0
    private var cursorWasNearPet = false

    // Pet Settings & Smooth Velocity-Coupled Roam state
    private var petScale: CGFloat = 1.0
    private var activePetId: String = "gemini-star"
    private var themeMode: String = "system"
    private var availablePets: [(id: String, name: String)] = [
        ("gemini-neko-tan", "双子猫娘 · 胖次狐Q版"),
        ("gemini-star", "星穹双子娘"),
        ("gemini-neko", "星辉猫娘"),
        ("gemini-witch", "星轨魔女")
    ]
    private var alwaysOnTop = true
    private var roamEnabled = false
    private var roamTimer: Timer?
    private var roamResumeTimer: Timer?
    private var roamDirection: CGFloat = 1.0
    private var roamLegDuration: TimeInterval = 4.0
    private var roamLegElapsed: TimeInterval = 0
    private var roamLastTickTime: TimeInterval = 0
    private var roamCurrentSpeed: CGFloat = 0
    private var lastWalkNotifiedDir = 0

    // Throw & Edge-Perch Gravity Physics state
    private var throwTimer: Timer?
    private var isThrowingPhysics = false
    private var throwVelocity: CGVector = .zero
    private var throwLastTickTime: TimeInterval = 0
    private var throwStartTime: TimeInterval = 0
    private var peakThrowImpactSpeed: CGFloat = 0

    private var shouldSuspendPetActivity: Bool {
        isTerminating || isScreenSleeping || petPanel == nil || !petPanel.isVisible || isPetPanelOccluded
    }

    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let env = ProcessInfo.processInfo.environment
        if let rawServerURL = env["GEMIPULSE_SERVER_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawServerURL.isEmpty,
           let parsedURL = URL(string: rawServerURL) {
            sidecarServerURL = parsedURL
        }
        sidecarToken = (env["GEMIPULSE_SIDECAR_TOKEN"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if let rawParentPid = env["GEMIPULSE_PARENT_PID"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           let parsedPid = Int32(rawParentPid), parsedPid > 1 {
            parentPid = pid_t(parsedPid)
        }

        acquireInstanceLockfile()
        setupSignalHandlers()
        setupStatusBarItem()
        setupPetPanel()
        setupModalWindow()
        setupInputAndPowerObservers()
        startParentWatchdogIfNeeded()

        if let attachedURL = sidecarServerURL {
            serverBaseURL = attachedURL
            loadInitialPages(baseURL: attachedURL)
        } else {
            startNodeServer()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        isTerminating = true
        stopRoamTimers()
        stopThrowPhysics(notifyLanded: false)
        parentProcessSource?.cancel()
        parentProcessSource = nil
        parentWatchdogTimer?.invalidate()
        parentWatchdogTimer = nil
        if let monitor = keyMonitor {
            NSEvent.removeMonitor(monitor)
            keyMonitor = nil
        }
        if let monitor = globalMouseMonitor {
            NSEvent.removeMonitor(monitor)
            globalMouseMonitor = nil
        }
        if let monitor = localMouseMonitor {
            NSEvent.removeMonitor(monitor)
            localMouseMonitor = nil
        }
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        NotificationCenter.default.removeObserver(self)
        terminateNodeServer()
        releaseInstanceLockfile()
    }

    // MARK: - Single-Instance Lockfile & Zero-Wakeup Parent Watchdog

    private func isGemiPulseProcess(_ pid: pid_t) -> Bool {
        var pathBuffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        let len = proc_pidpath(pid, &pathBuffer, UInt32(pathBuffer.count))
        if len > 0 {
            let procPath = String(cString: pathBuffer)
            return procPath.lowercased().contains("gemipulse")
        }
        return false
    }

    private func acquireInstanceLockfile() {
        let fm = FileManager.default
        let dir = lockfileURL.deletingLastPathComponent()
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)

        let myPid = getpid()
        if let existing = try? String(contentsOf: lockfileURL, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
           let oldVal = Int32(existing),
           oldVal > 1 {
            let oldPid = pid_t(oldVal)
            if oldPid != myPid && oldPid != parentPid {
                if (Darwin.kill(oldPid, 0) == 0 || Darwin.errno == EPERM) && isGemiPulseProcess(oldPid) {
                    Darwin.kill(oldPid, SIGTERM)
                    for _ in 0..<10 {
                        usleep(50_000)
                        if Darwin.kill(oldPid, 0) != 0 && Darwin.errno == ESRCH {
                            break
                        }
                    }
                    if Darwin.kill(oldPid, 0) == 0 && isGemiPulseProcess(oldPid) {
                        Darwin.kill(oldPid, SIGKILL)
                    }
                }
            }
        }

        try? "\(myPid)\n".write(to: lockfileURL, atomically: true, encoding: .utf8)
    }

    private func releaseInstanceLockfile() {
        guard let existing = try? String(contentsOf: lockfileURL, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
              let savedPid = Int32(existing),
              pid_t(savedPid) == getpid() else {
            return
        }
        try? FileManager.default.removeItem(at: lockfileURL)
    }

    private func startParentWatchdogIfNeeded() {
        guard parentPid > 1 else { return }
        if Darwin.kill(parentPid, 0) != 0 && Darwin.errno == ESRCH {
            NSApp.terminate(nil)
            return
        }
        // Kernel EVFILT_PROC exit monitor (0 idle CPU wakeups!)
        let procSource = DispatchSource.makeProcessSource(identifier: parentPid, eventMask: .exit, queue: .main)
        procSource.setEventHandler { [weak self] in
            guard let self, !self.isTerminating else { return }
            NSApp.terminate(nil)
        }
        procSource.resume()
        parentProcessSource = procSource
    }

    // MARK: - Signals, Input Monitors & Power/Sleep Guardrails

    private func setupSignalHandlers() {
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)

        let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSource.setEventHandler {
            NSApp.terminate(nil)
        }
        termSource.resume()
        sigtermSource = termSource

        let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSource.setEventHandler {
            NSApp.terminate(nil)
        }
        intSource.resume()
        sigintSource = intSource
    }

    private func setupInputAndPowerObservers() {
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            if event.keyCode == 53, self.modalWindow.isVisible, self.modalWindow.isKeyWindow {
                self.hideModal()
                return nil
            }
            return event
        }

        // Event-driven desktop pointer hit-testing & nearby cursor gaze (0 idle CPU wakeups when mouse is still!)
        globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] _ in
            Task { @MainActor in
                self?.handleDesktopPointerMoved()
            }
        }
        localMouseMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] event in
            self?.handleDesktopPointerMoved()
            return event
        }

        let wsCenter = NSWorkspace.shared.notificationCenter
        wsCenter.addObserver(
            self,
            selector: #selector(handleScreensDidSleep),
            name: NSWorkspace.screensDidSleepNotification,
            object: nil
        )
        wsCenter.addObserver(
            self,
            selector: #selector(handleScreensDidWake),
            name: NSWorkspace.screensDidWakeNotification,
            object: nil
        )

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWindowOcclusionChanged(_:)),
            name: NSWindow.didChangeOcclusionStateNotification,
            object: petPanel
        )
    }

    @objc private func handleScreensDidSleep() {
        isScreenSleeping = true
        syncActivitySuspensionState()
    }

    @objc private func handleScreensDidWake() {
        isScreenSleeping = false
        syncActivitySuspensionState()
        updatePetPanelClickThrough()
    }

    @objc private func handleWindowOcclusionChanged(_ notification: Notification) {
        guard let panel = petPanel else { return }
        isPetPanelOccluded = !panel.occlusionState.contains(.visible)
        syncActivitySuspensionState()
    }

    private func syncActivitySuspensionState() {
        let suspended = shouldSuspendPetActivity
        if suspended {
            pauseRoamForSuspension()
            stopThrowPhysics(notifyLanded: false)
        } else if roamEnabled && roamTimer == nil && roamResumeTimer == nil {
            scheduleNextRoamLeg(afterDelay: 0.6)
        }

        if isPetLoaded && lastSuspendedSent != suspended {
            lastSuspendedSent = suspended
            let arg = suspended ? "true" : "false"
            petWebView.evaluateJavaScript("window.__agySetSuspended?.(\(arg))", completionHandler: nil)
        }
    }

    // MARK: - Transparent Window Click-Through & Desktop Cursor Gaze

    private func interactiveScreenRects() -> [NSRect] {
        guard let panel = petPanel else { return [] }
        let pf = panel.frame
        if !jsHitRects.isEmpty {
            let vh = jsViewportHeight > 0 ? jsViewportHeight : pf.height
            return jsHitRects.map { r in
                NSRect(
                    x: pf.minX + r.origin.x,
                    y: pf.minY + (vh - r.origin.y - r.size.height),
                    width: r.size.width,
                    height: r.size.height
                )
            }
        }
        let spriteW = min(pf.width, ceil(168.0 * max(0.65, petScale)))
        let spriteH = min(pf.height, ceil(162.0 * max(0.65, petScale)))
        return [
            NSRect(
                x: pf.midX - spriteW / 2.0,
                y: pf.minY + 4.0,
                width: spriteW,
                height: spriteH
            )
        ]
    }

    private func primaryStageScreenRect() -> NSRect {
        let rects = interactiveScreenRects()
        if let first = rects.first {
            return first
        }
        return petPanel?.frame ?? .zero
    }

    private func updatePetPanelClickThrough(mouseLoc: NSPoint = NSEvent.mouseLocation) {
        guard let panel = petPanel, panel.isVisible else { return }
        if panel.isPopoverExpanded || panel.isNativeDragging || isThrowingPhysics {
            if panel.ignoresMouseEvents {
                panel.ignoresMouseEvents = false
            }
            return
        }

        let hit = interactiveScreenRects().contains { rect in
            rect.insetBy(dx: -4, dy: -4).contains(mouseLoc)
        }
        let shouldIgnore = !hit
        if panel.ignoresMouseEvents != shouldIgnore {
            panel.ignoresMouseEvents = shouldIgnore
        }
    }

    private func handleDesktopPointerMoved() {
        guard !shouldSuspendPetActivity else { return }
        let mouse = NSEvent.mouseLocation
        updatePetPanelClickThrough(mouseLoc: mouse)

        guard isPetLoaded, !petPanel.isPopoverExpanded, !petPanel.isNativeDragging else { return }
        let stageRect = primaryStageScreenRect()
        let stageCenter = NSPoint(x: stageRect.midX, y: stageRect.midY)
        let dist = hypot(mouse.x - stageCenter.x, mouse.y - stageCenter.y)
        let isNear = dist <= 260.0

        let now = ProcessInfo.processInfo.systemUptime
        if isNear {
            guard now - lastCursorEvalTime >= 0.032 else { return }
            lastCursorEvalTime = now
            cursorWasNearPet = true
            let nx = max(-1.0, min(1.0, (mouse.x - stageCenter.x) / 140.0))
            let ny = max(-1.0, min(1.0, (stageCenter.y - mouse.y) / 140.0))
            let script = String(format: "window.__agyNativeCursor?.(%.3f, %.3f, true)", Double(nx), Double(ny))
            petWebView.evaluateJavaScript(script, completionHandler: nil)
        } else if cursorWasNearPet {
            cursorWasNearPet = false
            lastCursorEvalTime = now
            petWebView.evaluateJavaScript("window.__agyNativeCursor?.(0, 0, false)", completionHandler: nil)
        }
    }

    // MARK: - Status Bar Tray & Context Menus

    private func setupStatusBarItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            button.image = makeTrayIcon()
            button.image?.isTemplate = true
            button.toolTip = "GemiPulse"
        }
        statusItem.menu = buildTrayMenu()
    }

    private func makeTrayIcon() -> NSImage {
        for symbolName in ["sparkles", "star.fill", "pawprint.fill"] {
            if let symbol = NSImage(systemSymbolName: symbolName, accessibilityDescription: "GemiPulse") {
                let config = NSImage.SymbolConfiguration(pointSize: 15, weight: .medium)
                let configured = symbol.withSymbolConfiguration(config) ?? symbol
                configured.isTemplate = true
                return configured
            }
        }
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: false) { _ in
            let path = NSBezierPath()
            path.move(to: NSPoint(x: 9.0, y: 16.0))
            path.curve(to: NSPoint(x: 16.0, y: 9.0), controlPoint1: NSPoint(x: 9.8, y: 11.4), controlPoint2: NSPoint(x: 11.4, y: 9.8))
            path.curve(to: NSPoint(x: 9.0, y: 2.0), controlPoint1: NSPoint(x: 11.4, y: 8.2), controlPoint2: NSPoint(x: 9.8, y: 6.6))
            path.curve(to: NSPoint(x: 2.0, y: 9.0), controlPoint1: NSPoint(x: 8.2, y: 6.6), controlPoint2: NSPoint(x: 6.6, y: 8.2))
            path.curve(to: NSPoint(x: 9.0, y: 16.0), controlPoint1: NSPoint(x: 6.6, y: 9.8), controlPoint2: NSPoint(x: 8.2, y: 11.4))
            path.close()
            NSColor.labelColor.setFill()
            path.fill()
            return true
        }
        image.isTemplate = true
        return image
    }

    private func buildPetSwitchSubmenu() -> NSMenu {
        let submenu = NSMenu()
        for pet in availablePets {
            let item = NSMenuItem(title: pet.name, action: #selector(handleSelectPet(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = pet.id
            item.state = (pet.id == activePetId) ? .on : .off
            submenu.addItem(item)
        }
        return submenu
    }

    private func buildThemeSubmenu() -> NSMenu {
        let submenu = NSMenu()
        let options: [(id: String, title: String)] = [
            ("system", "跟随系统"),
            ("light", "白天"),
            ("dark", "黑夜")
        ]
        for opt in options {
            let item = NSMenuItem(title: opt.title, action: #selector(handleSelectTheme(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = opt.id
            item.state = (opt.id == themeMode) ? .on : .off
            submenu.addItem(item)
        }
        return submenu
    }

    private func buildSharedActionItems(into menu: NSMenu, includeConfigDir: Bool) {
        menu.addItem(makeMenuItem("打开 GemiPulse", action: #selector(handleOpenOverview)))
        menu.addItem(makeMenuItem("投喂香蕉星糖", action: #selector(handleFeedTreat)))
        menu.addItem(makeMenuItem("星灵定制工坊", action: #selector(handleOpenStudio)))

        let switchItem = NSMenuItem(title: "切换星灵", action: nil, keyEquivalent: "")
        switchItem.submenu = buildPetSwitchSubmenu()
        menu.addItem(switchItem)

        let themeItem = NSMenuItem(title: "外观主题", action: nil, keyEquivalent: "")
        themeItem.submenu = buildThemeSubmenu()
        menu.addItem(themeItem)

        menu.addItem(.separator())

        let roamItem = makeMenuItem("桌面漫步", action: #selector(handleToggleRoam))
        roamItem.state = roamEnabled ? .on : .off
        menu.addItem(roamItem)

        let topItem = makeMenuItem("窗口置顶", action: #selector(handleToggleAlwaysOnTop))
        topItem.state = alwaysOnTop ? .on : .off
        menu.addItem(topItem)

        menu.addItem(makeMenuItem(isSidecarAttached ? "隐藏星灵" : "显示/隐藏星灵", action: #selector(handleTogglePet)))
        menu.addItem(makeMenuItem("立即刷新", action: #selector(handleRefreshData)))
        if includeConfigDir {
            menu.addItem(makeMenuItem("打开配置目录 ~/.gemini/config/gemipulse", action: #selector(handleOpenConfigDir)))
        }
        menu.addItem(makeMenuItem("重置位置", action: #selector(handleResetPetPosition)))
        menu.addItem(.separator())
        menu.addItem(makeMenuItem("退出 GemiPulse", action: #selector(handleQuitApp)))
    }

    private func buildTrayMenu() -> NSMenu {
        let menu = NSMenu()
        buildSharedActionItems(into: menu, includeConfigDir: true)
        return menu
    }

    private func buildPetContextMenu() -> NSMenu {
        let menu = NSMenu()
        buildSharedActionItems(into: menu, includeConfigDir: false)
        return menu
    }

    private func refreshTrayMenu() {
        statusItem?.menu = buildTrayMenu()
    }

    private func makeMenuItem(_ title: String, action: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        return item
    }

    // MARK: - Windows & WebViews

    private func elevatedModalLevel() -> NSWindow.Level {
        NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.floatingWindow)) + 2)
    }

    private func setupPetPanel() {
        let initialFrame = initialPetFrame()
        petPanel = DraggablePetPanel(
            contentRect: initialFrame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        petPanel.level = alwaysOnTop ? .floating : .normal
        petPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        petPanel.isOpaque = false
        petPanel.backgroundColor = .clear
        petPanel.hasShadow = false
        petPanel.hidesOnDeactivate = false
        petPanel.isFloatingPanel = true
        petPanel.becomesKeyOnlyIfNeeded = true
        petPanel.isMovable = false
        petPanel.acceptsMouseMovedEvents = true

        petPanel.clampAndSnapOrigin = { [weak self] origin, size, snap in
            guard let self else { return origin }
            let screen = self.preferredScreen(forPoint: NSPoint(x: origin.x + size.width / 2, y: origin.y + size.height / 2))
            var rect = self.clampedFrame(NSRect(origin: origin, size: size), within: screen)
            if snap, let vf = screen?.visibleFrame {
                let t = LayoutConst.edgeSnapThreshold
                if abs(rect.minX - vf.minX) <= t { rect.origin.x = vf.minX }
                else if abs(vf.maxX - rect.maxX) <= t { rect.origin.x = vf.maxX - rect.width }
                if abs(rect.minY - vf.minY) <= t { rect.origin.y = vf.minY }
                else if abs(vf.maxY - rect.maxY) <= t { rect.origin.y = vf.maxY - rect.height }
            }
            return rect.origin
        }
        petPanel.onMouseDown = { [weak self] in
            self?.stopThrowPhysics(notifyLanded: false)
        }
        petPanel.onDragPhaseChanged = { [weak self] phase in
            guard let self else { return }
            self.updatePetPanelClickThrough()
            guard self.isPetLoaded else { return }
            if phase == "start" {
                self.notifyStepStop()
                self.petWebView.evaluateJavaScript("window.__agyNativeDrag?.('start')", completionHandler: nil)
            } else if phase == "end" {
                self.petWebView.evaluateJavaScript("window.__agyNativeDrag?.('end', 260)", completionHandler: nil)
            }
        }
        petPanel.onDragVelocity = { [weak self] vx, vy in
            guard let self, self.isPetLoaded else { return }
            let script = String(format: "window.__agyNativeDragMove?.(%.1f, %.1f)", Double(vx), Double(vy))
            self.petWebView.evaluateJavaScript(script, completionHandler: nil)
        }
        petPanel.onDragReleased = { [weak self] origin, vx, vy in
            self?.handlePetDragReleased(origin: origin, vx: vx, vy: vy)
        }

        let config = WKWebViewConfiguration()
        config.userContentController.add(WeakScriptMessageHandler(target: self), name: "petBridge")

        petWebView = WKWebView(frame: NSRect(origin: .zero, size: initialFrame.size), configuration: config)
        petWebView.autoresizingMask = [.width, .height]
        petWebView.setValue(false, forKey: "drawsBackground")
        petWebView.underPageBackgroundColor = .clear
        petWebView.allowsMagnification = false
        petWebView.navigationDelegate = self

        petPanel.contentView = petWebView
        petPanel.orderFrontRegardless()
        updatePetPanelClickThrough()
    }

    private func setupModalWindow() {
        let initialFrame = centeredModalFrame()
        modalWindow = ModalWindow(
            contentRect: initialFrame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        modalWindow.title = "GemiPulse"
        modalWindow.level = elevatedModalLevel()
        modalWindow.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        modalWindow.isOpaque = false
        modalWindow.backgroundColor = .clear
        modalWindow.hasShadow = true
        modalWindow.isMovable = false
        modalWindow.onEscapePressed = { [weak self] in
            self?.hideModal()
        }

        let config = WKWebViewConfiguration()
        config.userContentController.add(WeakScriptMessageHandler(target: self), name: "modalBridge")

        modalWebView = WKWebView(frame: NSRect(origin: .zero, size: initialFrame.size), configuration: config)
        modalWebView.autoresizingMask = [.width, .height]
        modalWebView.setValue(false, forKey: "drawsBackground")
        modalWebView.underPageBackgroundColor = .clear
        modalWebView.allowsMagnification = false
        modalWebView.navigationDelegate = self

        modalWindow.contentView = modalWebView
    }

    // MARK: - Drag-and-Throw Gravity Physics + Edge Perching

    private func handlePetDragReleased(origin: NSPoint, vx: CGFloat, vy: CGFloat) {
        let releaseSpeed = hypot(vx, vy)
        if releaseSpeed > LayoutConst.throwSpeedThreshold && !shouldSuspendPetActivity {
            startThrowPhysics(vx: vx, vy: vy)
            return
        }

        var finalOrigin = origin
        if let clamp = petPanel.clampAndSnapOrigin {
            finalOrigin = clamp(finalOrigin, petPanel.frame.size, true)
        }
        petPanel.setFrameOrigin(finalOrigin)
        savePetOrigin()
        updatePetPanelClickThrough()
        if isPetLoaded {
            let impact = max(220, Int(releaseSpeed))
            petWebView.evaluateJavaScript("window.__agyNativeDrag?.('end', \(impact))", completionHandler: nil)
        }
    }

    private func startThrowPhysics(vx: CGFloat, vy: CGFloat) {
        stopThrowPhysics(notifyLanded: false)
        let speed = hypot(vx, vy)
        let scale = speed > LayoutConst.maxThrowSpeed ? (LayoutConst.maxThrowSpeed / speed) : 1.0
        let cvx = vx * scale
        let cvy = vy * scale

        isThrowingPhysics = true
        throwVelocity = CGVector(dx: cvx, dy: cvy)
        peakThrowImpactSpeed = hypot(cvx, cvy)
        let now = ProcessInfo.processInfo.systemUptime
        throwStartTime = now
        throwLastTickTime = now

        if isPetLoaded && abs(cvx) > 30 {
            let dir = cvx >= 0 ? 1 : -1
            petWebView.evaluateJavaScript("window.__agyNativeWalk?.(\(dir))", completionHandler: nil)
            petWebView.evaluateJavaScript("window.__agyNativeDrag?.('start')", completionHandler: nil)
        }

        throwTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.stepThrowPhysics()
            }
        }
    }

    private func stopThrowPhysics(notifyLanded: Bool, impactSpeed: CGFloat = 320) {
        let wasThrowing = isThrowingPhysics
        throwTimer?.invalidate()
        throwTimer = nil
        isThrowingPhysics = false
        throwVelocity = .zero
        if wasThrowing {
            savePetOrigin()
            updatePetPanelClickThrough()
            if notifyLanded && isPetLoaded {
                let impact = max(240, Int(impactSpeed))
                petWebView.evaluateJavaScript("window.__agyNativeDrag?.('end', \(impact))", completionHandler: nil)
            }
        }
    }

    private func stepThrowPhysics() {
        guard isThrowingPhysics, !shouldSuspendPetActivity else {
            stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
            return
        }

        let now = ProcessInfo.processInfo.systemUptime
        if now - throwStartTime > 3.6 {
            stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
            return
        }

        let dt = CGFloat(min(0.034, max(0.004, now - throwLastTickTime)))
        throwLastTickTime = now

        var frame = petPanel.frame
        let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.midY))
        guard let vf = screen?.visibleFrame else {
            stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
            return
        }

        // Integrate gravity + air resistance
        throwVelocity.dy += LayoutConst.gravity * dt
        let dragFactorX = CGFloat(pow(0.986, Double(dt * 60.0)))
        let dragFactorY = CGFloat(pow(0.994, Double(dt * 60.0)))
        throwVelocity.dx *= dragFactorX
        throwVelocity.dy *= dragFactorY

        var nextX = frame.origin.x + throwVelocity.dx * dt
        var nextY = frame.origin.y + throwVelocity.dy * dt

        let minX = vf.minX
        let maxX = max(minX, vf.maxX - frame.width)
        let floorY = vf.minY
        let ceilY = max(floorY, vf.maxY - frame.height)

        // Ceiling bounce
        if nextY >= ceilY {
            nextY = ceilY
            throwVelocity.dy = -abs(throwVelocity.dy) * 0.42
        }

        // Left / Right screen edge perching vs wall bank-bounce
        if nextX <= minX || nextX >= maxX {
            let hitLeft = nextX <= minX
            nextX = hitLeft ? minX : maxX
            let wallImpact = hypot(throwVelocity.dx, throwVelocity.dy)
            peakThrowImpactSpeed = max(peakThrowImpactSpeed, wallImpact)

            // Perch cleanly onto screen side edge on moderate side toss above floor!
            if nextY > floorY + 56 && abs(throwVelocity.dx) < 680 && abs(throwVelocity.dy) < 560 {
                frame.origin = NSPoint(x: nextX, y: min(ceilY, max(floorY, nextY)))
                petPanel.setFrameOrigin(frame.origin)
                if isPetLoaded {
                    let inwardDir = hitLeft ? 1 : -1
                    petWebView.evaluateJavaScript("window.__agyNativeStep?.(0, 0, \(inwardDir))", completionHandler: nil)
                    petWebView.evaluateJavaScript("window.__agyNativeStep?.(0, 0, 0)", completionHandler: nil)
                }
                stopThrowPhysics(notifyLanded: true, impactSpeed: wallImpact)
                return
            }

            throwVelocity.dx = (hitLeft ? abs(throwVelocity.dx) : -abs(throwVelocity.dx)) * 0.52
        }

        // Dock floor bounce & settle
        if nextY <= floorY {
            nextY = floorY
            let floorImpact = abs(throwVelocity.dy)
            peakThrowImpactSpeed = max(peakThrowImpactSpeed, floorImpact)

            if floorImpact > 175 {
                throwVelocity.dy = floorImpact * 0.36
                throwVelocity.dx *= 0.74
                if isPetLoaded {
                    petWebView.evaluateJavaScript("window.__agyNativeBounce?.(\(Int(floorImpact)))", completionHandler: nil)
                }
            } else {
                throwVelocity.dy = 0
                throwVelocity.dx *= 0.78
                if abs(throwVelocity.dx) < 20 {
                    frame.origin = NSPoint(x: nextX, y: floorY)
                    petPanel.setFrameOrigin(frame.origin)
                    stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
                    return
                }
            }
        }

        frame.origin = NSPoint(x: nextX, y: nextY)
        petPanel.setFrameOrigin(frame.origin)
        if isPetLoaded {
            let script = String(format: "window.__agyNativeDragMove?.(%.1f, %.1f)", Double(throwVelocity.dx), Double(throwVelocity.dy))
            petWebView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    // MARK: - Screen & Geometry Helpers

    private func preferredScreen(forPoint point: NSPoint? = nil) -> NSScreen? {
        if let point {
            if let containing = NSScreen.screens.first(where: { $0.frame.contains(point) }) {
                return containing
            }
        }
        return NSScreen.main ?? NSScreen.screens.first
    }

    private func defaultPetOrigin(forSize size: NSSize, on screen: NSScreen?) -> NSPoint {
        guard let visibleFrame = screen?.visibleFrame else {
            return NSPoint(x: 900, y: LayoutConst.petMargin)
        }
        let x = visibleFrame.maxX - size.width - LayoutConst.petMargin
        let y = visibleFrame.minY + LayoutConst.petMargin
        return NSPoint(x: x, y: y)
    }

    private func clampedFrame(_ frame: NSRect, within screen: NSScreen?) -> NSRect {
        guard let vf = screen?.visibleFrame else { return frame }
        var result = frame
        result.size.width = min(result.size.width, vf.width)
        result.size.height = min(result.size.height, vf.height)
        result.origin.x = min(max(result.origin.x, vf.minX), max(vf.minX, vf.maxX - result.size.width))
        result.origin.y = min(max(result.origin.y, vf.minY), max(vf.minY, vf.maxY - result.size.height))
        return result
    }

    private func collapsedPetSize() -> NSSize {
        let clampedScale = max(0.6, min(1.6, petScale))
        let width = max(LayoutConst.petBaseWidth, ceil(LayoutConst.petBaseWidth * max(1.0, clampedScale)))
        let height = ceil(LayoutConst.petCollapsedBaseHeight * max(0.88, clampedScale))
        return NSSize(width: width, height: height)
    }

    private func initialPetFrame() -> NSRect {
        let size = collapsedPetSize()
        let defaults = UserDefaults.standard
        if defaults.object(forKey: DefaultsKey.petOriginX) != nil,
           defaults.object(forKey: DefaultsKey.petOriginY) != nil {
            let savedOrigin = NSPoint(
                x: defaults.double(forKey: DefaultsKey.petOriginX),
                y: defaults.double(forKey: DefaultsKey.petOriginY)
            )
            let screen = preferredScreen(forPoint: savedOrigin)
            return clampedFrame(NSRect(origin: savedOrigin, size: size), within: screen)
        }
        let screen = preferredScreen()
        return clampedFrame(
            NSRect(origin: defaultPetOrigin(forSize: size, on: screen), size: size),
            within: screen
        )
    }

    private func centeredModalFrame() -> NSRect {
        let screen = preferredScreen(forPoint: petPanel?.frame.origin)
        guard let vf = screen?.visibleFrame else {
            return NSRect(x: 200, y: 200, width: LayoutConst.modalWidth, height: LayoutConst.modalHeight)
        }
        let width = min(LayoutConst.modalWidth, max(480, vf.width - 40))
        let height = min(LayoutConst.modalHeight, max(420, vf.height - 40))
        let origin = NSPoint(
            x: floor(vf.minX + (vf.width - width) / 2),
            y: floor(vf.minY + (vf.height - height) / 2)
        )
        return NSRect(origin: origin, size: NSSize(width: width, height: height))
    }

    private func savePetOrigin() {
        let defaults = UserDefaults.standard
        defaults.set(Double(petPanel.frame.origin.x), forKey: DefaultsKey.petOriginX)
        defaults.set(Double(petPanel.frame.origin.y), forKey: DefaultsKey.petOriginY)
    }

    // MARK: - Child Node Server Lifecycle

    private func resolveAppDirectory() -> URL? {
        let fm = FileManager.default
        var candidates: [URL] = []

        if let resourcePath = Bundle.main.resourcePath {
            candidates.append(URL(fileURLWithPath: resourcePath).appendingPathComponent("app", isDirectory: true))
        }
        if let envDir = ProcessInfo.processInfo.environment["GEMIPULSE_APP_DIR"], !envDir.isEmpty {
            candidates.append(URL(fileURLWithPath: envDir, isDirectory: true))
        }
        if let legacyDir = ProcessInfo.processInfo.environment["AGY_PET_APP_DIR"], !legacyDir.isEmpty {
            candidates.append(URL(fileURLWithPath: legacyDir, isDirectory: true))
        }
        candidates.append(URL(fileURLWithPath: fm.currentDirectoryPath, isDirectory: true))

        for dir in candidates {
            let serverFile = dir.appendingPathComponent("core/server.mjs").path
            let uiDir = dir.appendingPathComponent("ui").path
            if fm.fileExists(atPath: serverFile), fm.fileExists(atPath: uiDir) {
                return dir
            }
        }
        return nil
    }

    private func resolveNodeExecutable() -> (executable: URL, prefixArgs: [String]) {
        let fm = FileManager.default
        for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
            if fm.isExecutableFile(atPath: candidate) {
                return (URL(fileURLWithPath: candidate), [])
            }
        }
        return (URL(fileURLWithPath: "/usr/bin/env"), ["node"])
    }

    private func startNodeServer() {
        guard let appDir = resolveAppDirectory() else {
            NSLog("GemiPulse: failed to locate core/server.mjs and ui/")
            return
        }

        let serverPath = appDir.appendingPathComponent("core/server.mjs").path
        let (nodeURL, prefixArgs) = resolveNodeExecutable()

        let process = Process()
        process.executableURL = nodeURL
        process.arguments = prefixArgs + [
            "--no-warnings",
            serverPath,
            "--port=19527",
            "--host=127.0.0.1"
        ]
        process.currentDirectoryURL = appDir

        var env = ProcessInfo.processInfo.environment
        let existingPath = env["PATH"] ?? "/usr/bin:/bin"
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:\(existingPath)"
        process.environment = env

        let outPipe = Pipe()
        let errPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = errPipe

        outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            DispatchQueue.main.async {
                self?.consumeServerStdout(chunk)
            }
        }

        errPipe.fileHandleForReading.readabilityHandler = { handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            if let text = String(data: chunk, encoding: .utf8), !text.isEmpty {
                NSLog("GemiPulse server stderr: %@", text.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }

        process.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self else { return }
                self.stdoutPipe?.fileHandleForReading.readabilityHandler = nil
                self.stderrPipe?.fileHandleForReading.readabilityHandler = nil
                if !self.isTerminating && proc.terminationStatus != 0 {
                    NSLog("GemiPulse server exited unexpectedly with status %d", proc.terminationStatus)
                }
            }
        }

        do {
            try process.run()
            self.serverProcess = process
            self.stdoutPipe = outPipe
            self.stderrPipe = errPipe
        } catch {
            NSLog("GemiPulse: failed to spawn Node server: %@", error.localizedDescription)
        }
    }

    private func consumeServerStdout(_ data: Data) {
        stdoutBuffer.append(data)
        while let newlineIndex = stdoutBuffer.firstIndex(of: 0x0A) {
            let lineData = stdoutBuffer.subdata(in: 0..<newlineIndex)
            stdoutBuffer.removeSubrange(0...newlineIndex)
            guard let line = String(data: lineData, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines),
                !line.isEmpty else {
                continue
            }
            if serverBaseURL == nil, let readyURL = parseReadyURL(from: line) {
                serverBaseURL = readyURL
                loadInitialPages(baseURL: readyURL)
            }
        }
    }

    private func parseReadyURL(from line: String) -> URL? {
        guard let range = line.range(of: #"READY\s+(http://127\.0\.0\.1:\d+)"#, options: .regularExpression) else {
            return nil
        }
        let matched = String(line[range])
        let parts = matched.split(whereSeparator: { $0.isWhitespace })
        guard parts.count >= 2 else { return nil }
        return URL(string: String(parts[1]))
    }

    private func urlWithToken(_ url: URL) -> URL {
        guard !sidecarToken.isEmpty,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return url
        }
        var items = components.queryItems ?? []
        if !items.contains(where: { $0.name == "token" }) {
            items.append(URLQueryItem(name: "token", value: sidecarToken))
        }
        components.queryItems = items
        return components.url ?? url
    }

    private func authorizedRequest(url: URL, method: String = "GET", body: Data? = nil) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 5
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        if !sidecarToken.isEmpty {
            request.setValue(sidecarToken, forHTTPHeaderField: "X-Sidecar-Token")
        }
        return request
    }

    private func loadInitialPages(baseURL: URL) {
        let petURL = urlWithToken(baseURL.appendingPathComponent("pet.html"))
        petWebView.load(URLRequest(url: petURL))
        fetchPetCatalogFromServer()

        if let target = pendingModalTarget {
            loadModalURL(baseURL: baseURL, view: target.view, model: target.model, subview: target.subview)
        } else if isSidecarAttached {
            var rootComps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
            rootComps?.path = "/"
            let rootURL = urlWithToken(rootComps?.url ?? baseURL)
            isModalLoaded = false
            modalWebView.load(URLRequest(url: rootURL))
        } else {
            loadModalURL(baseURL: baseURL, view: "overview", model: nil, subview: nil)
        }
    }

    private func loadModalURL(baseURL: URL, view: String, model: String?, subview: String?) {
        let targetURL: URL
        if isSidecarAttached {
            var rootComps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
            rootComps?.path = "/"
            targetURL = rootComps?.url ?? baseURL
        } else {
            targetURL = baseURL.appendingPathComponent("modal.html")
        }
        var components = URLComponents(url: targetURL, resolvingAgainstBaseURL: false)
        var items = [URLQueryItem(name: "view", value: view)]
        if let model, !model.isEmpty {
            items.append(URLQueryItem(name: "model", value: model))
        }
        if let subview, !subview.isEmpty {
            items.append(URLQueryItem(name: "subview", value: subview))
        }
        if !sidecarToken.isEmpty {
            items.append(URLQueryItem(name: "token", value: sidecarToken))
        }
        components?.queryItems = items
        if let url = components?.url {
            isModalLoaded = false
            modalWebView.load(URLRequest(url: url))
        }
    }

    private func terminateNodeServer() {
        stdoutPipe?.fileHandleForReading.readabilityHandler = nil
        stderrPipe?.fileHandleForReading.readabilityHandler = nil

        guard let process = serverProcess, process.isRunning else {
            serverProcess = nil
            return
        }

        let pid = process.processIdentifier
        process.terminate()

        let deadline = Date().addingTimeInterval(1.5)
        while process.isRunning && Date() < deadline {
            usleep(50_000)
        }

        if process.isRunning && pid > 0 {
            kill(pid, SIGKILL)
            process.waitUntilExit()
        }
        serverProcess = nil
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === petWebView {
            isPetLoaded = true
            lastSuspendedSent = nil
            syncActivitySuspensionState()
            updatePetPanelClickThrough()
        } else if webView === modalWebView {
            isModalLoaded = true
            modalWindow.invalidateShadow()
            if let pending = pendingModalTarget {
                pendingModalTarget = nil
                applyModalViewJS(view: pending.view, model: pending.model, subview: pending.subview)
            }
        }
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }

        if message.name == "petBridge" {
            handlePetBridgeAction(action, payload: body)
        } else if message.name == "modalBridge" {
            handleModalBridgeAction(action, payload: body)
        }
    }

    private func parseHitRects(from payload: [String: Any]) {
        if let vhNum = payload["viewportHeight"] as? NSNumber {
            jsViewportHeight = max(0, CGFloat(vhNum.doubleValue))
        }
        if let rawRects = payload["hitRects"] as? [[String: Any]] {
            jsHitRects = rawRects.compactMap { item in
                guard let x = (item["x"] as? NSNumber)?.doubleValue,
                      let y = (item["y"] as? NSNumber)?.doubleValue,
                      let w = (item["width"] as? NSNumber)?.doubleValue,
                      let h = (item["height"] as? NSNumber)?.doubleValue,
                      w > 0, h > 0 else {
                    return nil
                }
                return NSRect(x: x, y: y, width: w, height: h)
            }
        }
    }

    private func handlePetBridgeAction(_ action: String, payload: [String: Any]) {
        switch action {
        case "setPopoverOpen":
            let isOpen = (payload["open"] as? Bool) ?? false
            petPanel.isPopoverExpanded = isOpen
            parseHitRects(from: payload)
            if isOpen {
                notifyStepStop()
            }
            if let scaleNum = payload["scale"] as? NSNumber {
                petScale = max(0.6, min(1.6, CGFloat(scaleNum.doubleValue)))
            }
            let defaultHeight = isOpen ? LayoutConst.petDefaultPopoverHeight : collapsedPetSize().height
            let requestedHeight = (payload["height"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? defaultHeight
            let targetWidth = isOpen ? LayoutConst.petExpandedWidth : collapsedPetSize().width
            resizePetPanelKeepingBottomOrigin(targetWidth: targetWidth, requestedHeight: requestedHeight)
            updatePetPanelClickThrough()

        case "updateHitRects":
            parseHitRects(from: payload)
            updatePetPanelClickThrough()

        case "resizePet":
            if let scaleNum = payload["scale"] as? NSNumber {
                petScale = max(0.6, min(1.6, CGFloat(scaleNum.doubleValue)))
            }
            if !petPanel.isPopoverExpanded {
                let sz = collapsedPetSize()
                resizePetPanelKeepingBottomOrigin(targetWidth: sz.width, requestedHeight: sz.height)
                updatePetPanelClickThrough()
            }

        case "setPetSettings":
            if let settings = payload["settings"] as? [String: Any] {
                applyNativePetSettings(settings)
            }

        case "setAlwaysOnTop":
            let onTop = (payload["value"] as? Bool) ?? (payload["alwaysOnTop"] as? Bool) ?? true
            setAlwaysOnTop(onTop)

        case "setRoam":
            let enabled = (payload["value"] as? Bool) ?? (payload["roamEnabled"] as? Bool) ?? false
            setRoamEnabled(enabled)

        case "dragMove":
            let dx = CGFloat((payload["deltaX"] as? NSNumber)?.doubleValue ?? 0)
            let dy = CGFloat((payload["deltaY"] as? NSNumber)?.doubleValue ?? 0)
            var frame = petPanel.frame
            frame.origin.x += dx
            frame.origin.y -= dy
            let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.midY))
            frame = clampedFrame(frame, within: screen)
            petPanel.setFrameOrigin(frame.origin)

        case "dragEnd":
            savePetOrigin()
            updatePetPanelClickThrough()

        case "openModal":
            let view = (payload["view"] as? String) ?? "overview"
            let model = payload["model"] as? String
            let subview = payload["subview"] as? String
            openModal(view: view, model: model, subview: subview)

        case "toggleModal":
            if modalWindow.isVisible {
                hideModal()
            } else {
                let view = (payload["view"] as? String) ?? "overview"
                let model = payload["model"] as? String
                let subview = payload["subview"] as? String
                openModal(view: view, model: model, subview: subview)
            }

        case "openContextMenu", "contextMenu":
            fetchPetCatalogFromServer()
            let menu = buildPetContextMenu()
            menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)

        default:
            break
        }
    }

    private func handleModalBridgeAction(_ action: String, payload: [String: Any]) {
        switch action {
        case "closeModal":
            hideModal()

        case "dragMove":
            let dx = CGFloat((payload["deltaX"] as? NSNumber)?.doubleValue ?? 0)
            let dy = CGFloat((payload["deltaY"] as? NSNumber)?.doubleValue ?? 0)
            var frame = modalWindow.frame
            frame.origin.x += dx
            frame.origin.y -= dy
            let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.midY))
            if let vf = screen?.visibleFrame {
                let minVisibleTop = vf.minY + 60
                frame.origin.y = min(frame.origin.y, vf.maxY - frame.size.height)
                frame.origin.y = max(frame.origin.y, minVisibleTop - frame.size.height)
                frame.origin.x = min(max(frame.origin.x, vf.minX - frame.size.width + 80), vf.maxX - 80)
            }
            modalWindow.setFrameOrigin(frame.origin)

        default:
            break
        }
    }

    private func resizePetPanelKeepingBottomOrigin(targetWidth: CGFloat? = nil, requestedHeight: CGFloat) {
        var frame = petPanel.frame
        let oldWidth = frame.size.width
        let newWidth = targetWidth ?? oldWidth
        let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.minY))
        let maxScreenHeight: CGFloat
        if let vf = screen?.visibleFrame {
            maxScreenHeight = max(LayoutConst.petCollapsedBaseHeight, min(vf.height, vf.maxY - frame.origin.y))
        } else {
            maxScreenHeight = 640
        }
        let targetHeight = min(max(requestedHeight, LayoutConst.petMinHeight), maxScreenHeight)
        frame.origin.x -= (newWidth - oldWidth) / 2
        frame.size.width = ceil(newWidth)
        frame.size.height = ceil(targetHeight)
        if let vf = screen?.visibleFrame {
            frame.origin.x = min(max(frame.origin.x, vf.minX), max(vf.minX, vf.maxX - frame.size.width))
        }
        petPanel.setFrame(frame, display: true, animate: false)
    }

    // MARK: - Pet Settings & Smooth Velocity-Eased Roam Engine

    private func applyNativePetSettings(_ settings: [String: Any]) {
        if let id = settings["activePetId"] as? String, !id.isEmpty {
            activePetId = id
        }
        if let theme = settings["themeMode"] as? String,
           ["system", "light", "dark"].contains(theme) {
            themeMode = theme
        }
        if let scaleNum = settings["scale"] as? NSNumber {
            let nextScale = max(0.6, min(1.6, CGFloat(scaleNum.doubleValue)))
            if abs(nextScale - petScale) > 0.01 {
                petScale = nextScale
                if !petPanel.isPopoverExpanded {
                    let sz = collapsedPetSize()
                    resizePetPanelKeepingBottomOrigin(targetWidth: sz.width, requestedHeight: sz.height)
                    updatePetPanelClickThrough()
                }
            }
        }
        if let top = settings["alwaysOnTop"] as? Bool {
            setAlwaysOnTop(top)
        }
        if let roam = settings["roamEnabled"] as? Bool {
            setRoamEnabled(roam)
        }
        refreshTrayMenu()
    }

    private func setAlwaysOnTop(_ enabled: Bool) {
        alwaysOnTop = enabled
        petPanel?.level = enabled ? .floating : .normal
        refreshTrayMenu()
    }

    private func setRoamEnabled(_ enabled: Bool) {
        let changed = (roamEnabled != enabled)
        roamEnabled = enabled
        if enabled {
            if changed || (roamTimer == nil && roamResumeTimer == nil) {
                startRoamLeg()
            }
        } else {
            stopRoamTimers()
        }
        refreshTrayMenu()
    }

    private func smoothStep01(_ x: Double) -> CGFloat {
        let t = max(0.0, min(1.0, x))
        return CGFloat(t * t * (3.0 - 2.0 * t))
    }

    private func startRoamLeg() {
        guard roamEnabled, !shouldSuspendPetActivity else { return }
        roamResumeTimer?.invalidate()
        roamResumeTimer = nil
        guard roamTimer == nil else { return }

        roamDirection = Bool.random() ? 1.0 : -1.0
        roamLegDuration = Double.random(in: 3.1...6.4)
        roamLegElapsed = 0
        roamCurrentSpeed = 0
        roamLastTickTime = ProcessInfo.processInfo.systemUptime

        roamTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.stepRoam()
            }
        }
    }

    private func scheduleNextRoamLeg(afterDelay delaySec: TimeInterval? = nil) {
        roamTimer?.invalidate()
        roamTimer = nil
        roamCurrentSpeed = 0
        notifyStepStop()

        guard roamEnabled, !shouldSuspendPetActivity else { return }
        roamResumeTimer?.invalidate()
        let pauseSec = delaySec ?? Double.random(in: 2.6...5.2)
        // One-shot pause timer: 0 CPU wakeups while standing still between walks!
        roamResumeTimer = Timer.scheduledTimer(withTimeInterval: pauseSec, repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.startRoamLeg()
            }
        }
    }

    private func pauseRoamForSuspension() {
        roamTimer?.invalidate()
        roamTimer = nil
        roamResumeTimer?.invalidate()
        roamResumeTimer = nil
        roamCurrentSpeed = 0
        notifyStepStop()
    }

    private func stopRoamTimers() {
        pauseRoamForSuspension()
    }

    private func notifyStepStop() {
        guard lastWalkNotifiedDir != 0 else { return }
        lastWalkNotifiedDir = 0
        if isPetLoaded {
            petWebView.evaluateJavaScript("window.__agyNativeStep?.(0, 0, 0); window.__agyNativeWalk?.(0);", completionHandler: nil)
        }
    }

    private func stepRoam() {
        guard roamEnabled,
              !shouldSuspendPetActivity,
              !petPanel.isPopoverExpanded,
              !petPanel.isNativeDragging,
              !isThrowingPhysics else {
            pauseRoamForSuspension()
            return
        }

        let now = ProcessInfo.processInfo.systemUptime
        let dt = min(0.05, max(0.004, now - roamLastTickTime))
        roamLastTickTime = now

        let charRect = primaryStageScreenRect()
        let pointerHoveringPet = charRect.contains(NSEvent.mouseLocation)

        let maxCruiseSpeed: CGFloat = 62.0
        let rampDuration: TimeInterval = 0.35

        let targetSpeed: CGFloat
        if pointerHoveringPet {
            // Smoothly decelerate to a polite stop when cursor hovers over her
            targetSpeed = 0
        } else {
            roamLegElapsed += dt
            let remaining = max(0.0, roamLegDuration - roamLegElapsed)
            let accelEase = smoothStep01(roamLegElapsed / rampDuration)
            let decelEase = smoothStep01(remaining / rampDuration)
            targetSpeed = maxCruiseSpeed * min(accelEase, decelEase)
        }

        let blend = CGFloat(1.0 - exp(-14.0 * dt))
        roamCurrentSpeed += (targetSpeed - roamCurrentSpeed) * blend

        if pointerHoveringPet && roamCurrentSpeed < 1.5 {
            roamCurrentSpeed = 0
            notifyStepStop()
            return
        }

        if !pointerHoveringPet && roamLegElapsed >= roamLegDuration && roamCurrentSpeed < 1.2 {
            savePetOrigin()
            scheduleNextRoamLeg()
            return
        }

        var frame = petPanel.frame
        let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.minY))
        guard let vf = screen?.visibleFrame else { return }

        var vx = roamDirection * roamCurrentSpeed
        var dx = vx * CGFloat(dt)
        var nextX = frame.origin.x + dx
        let minX = vf.minX + 8
        let maxX = max(minX, vf.maxX - frame.width - 8)

        if nextX <= minX {
            dx = minX - frame.origin.x
            nextX = minX
            roamDirection = 1.0
            vx = roamDirection * roamCurrentSpeed
        } else if nextX >= maxX {
            dx = maxX - frame.origin.x
            nextX = maxX
            roamDirection = -1.0
            vx = roamDirection * roamCurrentSpeed
        }

        let targetY = vf.minY + 4
        let nextY = abs(frame.origin.y - targetY) > 1.5
            ? frame.origin.y + (targetY - frame.origin.y) * CGFloat(1.0 - exp(-8.0 * dt))
            : targetY

        frame.origin = NSPoint(x: nextX, y: nextY)
        petPanel.setFrameOrigin(frame.origin)

        let dirInt = roamDirection >= 0 ? 1 : -1
        if isPetLoaded {
            if dirInt != lastWalkNotifiedDir {
                lastWalkNotifiedDir = dirInt
                petWebView.evaluateJavaScript("window.__agyNativeWalk?.(\(dirInt))", completionHandler: nil)
            }
            let stepScript = String(
                format: "window.__agyNativeStep?.(%.3f, %.2f, %d)",
                Double(dx),
                Double(vx),
                dirInt
            )
            petWebView.evaluateJavaScript(stepScript, completionHandler: nil)
        }
    }

    // MARK: - Server API Sync

    private func fetchPetCatalogFromServer() {
        guard let baseURL = serverBaseURL else { return }
        let url = urlWithToken(baseURL.appendingPathComponent("api/pets"))
        let request = authorizedRequest(url: url, method: "GET")
        URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
            guard let data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let pets = obj["pets"] as? [[String: Any]] else {
                return
            }
            let parsed: [(id: String, name: String)] = pets.compactMap { item in
                guard let id = item["id"] as? String, !id.isEmpty else { return nil }
                let name = (item["name"] as? String) ?? id
                return (id, name)
            }
            guard !parsed.isEmpty else { return }
            Task { @MainActor in
                self?.availablePets = parsed
                self?.refreshTrayMenu()
            }
        }.resume()
    }

    private func postPetSettingsUpdate(_ patch: [String: Any]) {
        guard let baseURL = serverBaseURL,
              let body = try? JSONSerialization.data(withJSONObject: patch) else {
            return
        }
        let request = authorizedRequest(
            url: baseURL.appendingPathComponent("api/pet-settings"),
            method: "POST",
            body: body
        )
        URLSession.shared.dataTask(with: request).resume()
    }

    private var pendingExitScheduled = false

    private func postPetSettingsAndTerminate(_ patch: [String: Any]) {
        petPanel?.orderOut(nil)
        modalWindow?.orderOut(nil)
        stopRoamTimers()
        stopThrowPhysics(notifyLanded: false)
        guard isSidecarAttached,
              let baseURL = serverBaseURL,
              let body = try? JSONSerialization.data(withJSONObject: patch) else {
            NSApp.terminate(nil)
            return
        }
        let request = authorizedRequest(
            url: baseURL.appendingPathComponent("api/pet-settings"),
            method: "POST",
            body: body
        )
        URLSession.shared.dataTask(with: request) { [weak self] _, _, _ in
            Task { @MainActor in
                guard let self, !self.pendingExitScheduled else { return }
                self.pendingExitScheduled = true
                NSApp.terminate(nil)
            }
        }.resume()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
            guard let self, !self.pendingExitScheduled else { return }
            self.pendingExitScheduled = true
            NSApp.terminate(nil)
        }
    }

    // MARK: - Modal & Menu Actions

    private func collapsePetPopoverAtomically() {
        guard petPanel != nil else { return }
        if petPanel.isPopoverExpanded {
            petPanel.isPopoverExpanded = false
            if isPetLoaded {
                petWebView.evaluateJavaScript("window.__agyPetCollapsePopover?.()", completionHandler: nil)
            }
            let sz = collapsedPetSize()
            resizePetPanelKeepingBottomOrigin(targetWidth: sz.width, requestedHeight: sz.height)
            updatePetPanelClickThrough()
        }
    }

    private func openModal(view: String, model: String?, subview: String? = nil) {
        collapsePetPopoverAtomically()
        modalWindow.level = elevatedModalLevel()
        if !modalWindow.isVisible {
            modalWindow.setFrame(centeredModalFrame(), display: true)
        }
        modalWindow.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        guard let baseURL = serverBaseURL else {
            pendingModalTarget = (view, model, subview)
            return
        }

        if isModalLoaded {
            applyModalViewJS(view: view, model: model, subview: subview) { [weak self] handled in
                if !handled {
                    self?.loadModalURL(baseURL: baseURL, view: view, model: model, subview: subview)
                }
            }
        } else {
            pendingModalTarget = (view, model, subview)
            if modalWebView.url == nil {
                loadModalURL(baseURL: baseURL, view: view, model: model, subview: subview)
            }
        }
    }

    private func applyModalViewJS(
        view: String,
        model: String?,
        subview: String? = nil,
        completion: (@MainActor (Bool) -> Void)? = nil
    ) {
        let modelArg: Any = model ?? NSNull()
        let subviewArg: Any = subview ?? NSNull()
        guard let argsData = try? JSONSerialization.data(withJSONObject: [view, modelArg, subviewArg]),
              let argsJSON = String(data: argsData, encoding: .utf8) else {
            completion?(false)
            return
        }

        let script = """
        (function() {
            const args = \(argsJSON);
            if (typeof window.__agyModalSetView === 'function') {
                window.__agyModalSetView(args[0], args[1], args[2]);
                return true;
            }
            return false;
        })();
        """

        modalWebView.evaluateJavaScript(script) { result, error in
            Task { @MainActor in
                if error != nil {
                    completion?(false)
                    return
                }
                let ok = (result as? Bool) ?? false
                completion?(ok)
            }
        }
    }

    private func hideModal() {
        modalWindow.orderOut(nil)
    }

    @objc private func handleOpenOverview() {
        openModal(view: "overview", model: nil, subview: "insights")
    }

    @objc private func handleFeedTreat() {
        collapsePetPopoverAtomically()
        if !petPanel.isVisible {
            petPanel.orderFrontRegardless()
            syncActivitySuspensionState()
        }
        if isPetLoaded {
            petWebView.evaluateJavaScript("window.__agyFeedTreat?.()", completionHandler: nil)
        }
    }

    @objc private func handleOpenStudio() {
        openModal(view: "overview", model: nil, subview: "studio")
    }

    @objc private func handleSelectPet(_ sender: NSMenuItem) {
        guard let petId = sender.representedObject as? String, !petId.isEmpty else { return }
        activePetId = petId
        refreshTrayMenu()
        postPetSettingsUpdate(["activePetId": petId])
    }

    @objc private func handleSelectTheme(_ sender: NSMenuItem) {
        guard let mode = sender.representedObject as? String,
              ["system", "light", "dark"].contains(mode) else {
            return
        }
        themeMode = mode
        refreshTrayMenu()
        postPetSettingsUpdate(["themeMode": mode])

        let js = "window.GemiPulseTheme?.setMode?.('\(mode)', { persist: false })"
        if isPetLoaded {
            petWebView.evaluateJavaScript(js, completionHandler: nil)
        }
        if isModalLoaded {
            modalWebView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    @objc private func handleToggleRoam() {
        let next = !roamEnabled
        setRoamEnabled(next)
        postPetSettingsUpdate(["roamEnabled": next])
    }

    @objc private func handleToggleAlwaysOnTop() {
        let next = !alwaysOnTop
        setAlwaysOnTop(next)
        postPetSettingsUpdate(["alwaysOnTop": next])
    }

    @objc private func handleTogglePet() {
        if isSidecarAttached {
            postPetSettingsAndTerminate(["desktopPetEnabled": false])
            return
        }
        if petPanel.isVisible {
            petPanel.orderOut(nil)
            syncActivitySuspensionState()
        } else {
            petPanel.orderFrontRegardless()
            isPetPanelOccluded = false
            syncActivitySuspensionState()
            updatePetPanelClickThrough()
        }
    }

    @objc private func handleRefreshData() {
        fetchPetCatalogFromServer()
        guard let baseURL = serverBaseURL else { return }
        let request = authorizedRequest(
            url: baseURL.appendingPathComponent("api/refresh"),
            method: "POST",
            body: Data("{}".utf8)
        )
        URLSession.shared.dataTask(with: request) { [weak self] _, _, error in
            if let error {
                NSLog("GemiPulse refresh failed: %@", error.localizedDescription)
                return
            }
            Task { @MainActor in
                guard let self else { return }
                if self.isPetLoaded {
                    _ = try? await self.petWebView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('agy:refresh'))")
                }
                if self.isModalLoaded && self.modalWindow.isVisible {
                    _ = try? await self.modalWebView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('agy:refresh'))")
                }
            }
        }.resume()
    }

    @objc private func handleOpenConfigDir() {
        let configDir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".gemini/config/gemipulse", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
            NSWorkspace.shared.open(configDir)
        } catch {
            NSLog("GemiPulse: failed to create/open config directory: %@", error.localizedDescription)
        }
    }

    @objc private func handleResetPetPosition() {
        stopThrowPhysics(notifyLanded: false)
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: DefaultsKey.petOriginX)
        defaults.removeObject(forKey: DefaultsKey.petOriginY)

        let screen = preferredScreen()
        var frame = petPanel.frame
        frame.origin = defaultPetOrigin(forSize: frame.size, on: screen)
        frame = clampedFrame(frame, within: screen)
        petPanel.setFrameOrigin(frame.origin)
        petPanel.orderFrontRegardless()
        isPetPanelOccluded = false
        syncActivitySuspensionState()
        updatePetPanelClickThrough()
    }

    @objc private func handleQuitApp() {
        if isSidecarAttached {
            postPetSettingsAndTerminate(["desktopPetEnabled": false])
            return
        }
        NSApp.terminate(nil)
    }
}
