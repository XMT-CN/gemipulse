import AppKit
import ApplicationServices
import Darwin
import Foundation
import ImageIO
import Vision
import WebKit

private enum DefaultsKey {
    static let petOriginX = "GemiPulseOriginX"
    static let petOriginY = "GemiPulseOriginY"
    static let clipboardAutoSync = "GemiPulseClipboardAutoSync"
}

private enum LayoutConst {
    static let petBaseWidth: CGFloat = 340
    static let petCollapsedBaseHeight: CGFloat = 250
    static let petExpandedWidth: CGFloat = 360
    static let petPopoverCardWidth: CGFloat = 328
    static let petDefaultPopoverHeight: CGFloat = 680
    static let petMinHeight: CGFloat = 220
    static let petMargin: CGFloat = 16
    static let edgeSnapThreshold: CGFloat = 14
    static let bezelPeekDragThreshold: CGFloat = 18
    static let bezelPeekCenterNearEdge: CGFloat = 26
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
    var shouldStartNativeDragAtScreenPoint: ((NSPoint) -> Bool)?
    var onMouseDown: (() -> Void)?
    var onDragPhaseChanged: ((String) -> Void)?
    var onDragMoved: (() -> Void)?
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

    // Allow transparent padding of petPanel to overhang left/right/bottom screen borders!
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        return frameRect
    }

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
        switch event.type {
        case .leftMouseDown:
            onMouseDown?()
            let mouse = NSEvent.mouseLocation
            let canDrag = shouldStartNativeDragAtScreenPoint?(mouse) ?? true
            guard canDrag else {
                trackingMouseDown = false
                isNativeDragging = false
                dragSamples.removeAll()
                if isPopoverExpanded && !isKeyWindow {
                    makeKey()
                }
                super.sendEvent(event)
                return
            }
            trackingMouseDown = true
            isNativeDragging = false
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
                // Re-anchor after any peek-exit frame adjustment so cursor stays glued to pet
                dragStartMouseScreen = currentMouse
                dragStartWindowOrigin = frame.origin
            }
            if isNativeDragging {
                if let prev = prevSample {
                    let dt = max(0.006, now - prev.time)
                    let instVx = (currentMouse.x - prev.pt.x) / CGFloat(dt)
                    let instVy = (currentMouse.y - prev.pt.y) / CGFloat(dt)
                    onDragVelocity?(instVx, instVy)
                }
                let moveDx = currentMouse.x - dragStartMouseScreen.x
                let moveDy = currentMouse.y - dragStartMouseScreen.y
                var nextOrigin = NSPoint(x: dragStartWindowOrigin.x + moveDx, y: dragStartWindowOrigin.y + moveDy)
                if let clamp = clampAndSnapOrigin {
                    nextOrigin = clamp(nextOrigin, frame.size, false)
                }
                setFrameOrigin(nextOrigin)
                onDragMoved?()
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
                    // Deliver an off-element mouseUp so WebKit clears :active without firing click on #quotaPill / pet!
                    if let cancelUp = NSEvent.mouseEvent(
                        with: .leftMouseUp,
                        location: NSPoint(x: -50, y: -50),
                        modifierFlags: event.modifierFlags,
                        timestamp: event.timestamp,
                        windowNumber: windowNumber,
                        context: nil,
                        eventNumber: event.eventNumber,
                        clickCount: 0,
                        pressure: 0
                    ) {
                        super.sendEvent(cancelUp)
                    }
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

@MainActor
final class AlwaysHoverWKWebView: WKWebView {
    private static let trackingTagKey = "gpAlwaysHover"
    private var alwaysHoverTrackingArea: NSTrackingArea?
    private var lastInactiveDispatchUptime: TimeInterval = 0
    private var inactiveCursorInside = false
    var enablePetDropzone = false
    var onDropHoverChanged: ((Bool) -> Void)?
    var onDropPayloadReceived: (([String], String?, Data?) -> Bool)?

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard enablePetDropzone else { return super.draggingEntered(sender) }
        onDropHoverChanged?(true)
        return .copy
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard enablePetDropzone else { return super.draggingUpdated(sender) }
        return .copy
    }

    override func draggingExited(_ sender: NSDraggingInfo?) {
        if enablePetDropzone {
            onDropHoverChanged?(false)
            return
        }
        super.draggingExited(sender)
    }

    override func draggingEnded(_ sender: NSDraggingInfo) {
        if enablePetDropzone {
            onDropHoverChanged?(false)
            return
        }
        super.draggingEnded(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard enablePetDropzone else { return super.performDragOperation(sender) }
        onDropHoverChanged?(false)
        let pb = sender.draggingPasteboard
        var filePaths: [String] = []
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] {
            filePaths = urls.map { $0.path }.filter { !$0.isEmpty }
        }
        let imgData = filePaths.isEmpty ? (pb.data(forType: .png) ?? pb.data(forType: .tiff)) : nil
        let rawText = (filePaths.isEmpty && imgData == nil) ? pb.string(forType: .string) : nil
        return onDropPayloadReceived?(filePaths, rawText, imgData) ?? false
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = alwaysHoverTrackingArea {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .mouseMoved, .inVisibleRect, .activeAlways],
            owner: self,
            userInfo: [Self.trackingTagKey: true]
        )
        addTrackingArea(area)
        alwaysHoverTrackingArea = area
    }

    private var needsInactiveSyntheticHover: Bool {
        !NSApp.isActive || window?.isKeyWindow != true
    }

    private func isOurAlwaysTrackingEvent(_ event: NSEvent) -> Bool {
        (event.trackingArea?.userInfo?[Self.trackingTagKey] as? Bool) == true
    }

    func dispatchScreenHover(screenPoint: NSPoint, phase: String, force: Bool = false) {
        guard let win = window, bounds.width > 1, bounds.height > 1 else { return }
        let winPt = win.convertPoint(fromScreen: screenPoint)
        dispatchWindowPointHover(winPt, phase: phase, force: force)
    }

    func dispatchWindowPointHover(_ winPt: NSPoint, phase: String, force: Bool = false) {
        guard bounds.width > 1, bounds.height > 1 else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if phase == "move" && !force && (now - lastInactiveDispatchUptime) < (1.0 / 90.0) {
            return
        }
        lastInactiveDispatchUptime = now

        let localPt = convert(winPt, from: nil)
        let cssX = localPt.x
        let cssY = isFlipped ? localPt.y : (bounds.height - localPt.y)
        let nx = max(0.0, min(1.0, cssX / bounds.width))
        let ny = max(0.0, min(1.0, cssY / bounds.height))
        let script = String(
            format: "window.__agyDispatchInactiveHover?.(%.5f, %.5f, '%@')",
            Double(nx),
            Double(ny),
            phase
        )
        evaluateJavaScript(script, completionHandler: nil)
    }

    override func mouseEntered(with event: NSEvent) {
        if isOurAlwaysTrackingEvent(event) {
            inactiveCursorInside = true
            dispatchWindowPointHover(event.locationInWindow, phase: "move", force: true)
            return
        }
        super.mouseEntered(with: event)
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        inactiveCursorInside = true
        dispatchWindowPointHover(event.locationInWindow, phase: "move")
    }

    override func mouseExited(with event: NSEvent) {
        if isOurAlwaysTrackingEvent(event) {
            if inactiveCursorInside || needsInactiveSyntheticHover {
                inactiveCursorInside = false
                dispatchWindowPointHover(event.locationInWindow, phase: "leave", force: true)
            }
            return
        }
        super.mouseExited(with: event)
    }
}

@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var statusItem: NSStatusItem!
    private var petPanel: DraggablePetPanel!
    private var petWebView: AlwaysHoverWKWebView!
    private var modalWindow: ModalWindow!
    private var modalWebView: AlwaysHoverWKWebView!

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

    // Zero-Permission Clipboard Vision OCR Auto-Sync (L1)
    private var clipboardSyncTimer: Timer?
    private var lastPasteboardChangeCount: Int = -1
    private var clipboardOcrInFlight = false
    private var lastAutoSyncedSignature: String = ""
    private var lastAutoSyncedChangeCount: Int = -1
    private var lastAutoSyncedAt: Date?
    private var clipboardAutoSyncEnabled: Bool = {
        if UserDefaults.standard.object(forKey: DefaultsKey.clipboardAutoSync) == nil {
            return true
        }
        return UserDefaults.standard.bool(forKey: DefaultsKey.clipboardAutoSync)
    }()

    // Click-through, Drag Hit-Testing, Sprite Geometry & Desktop Cursor Gaze state
    private var jsHitRects: [NSRect] = []
    private var jsDragRects: [NSRect] = []
    private var jsNoDragRects: [NSRect] = []
    private var jsSpriteBounds: NSRect?
    private var hasDedicatedPeekSprite = false
    private var jsPeekRightBezelX: CGFloat?
    private var jsPeekLeftBezelX: CGFloat?
    private var jsPeekVisibleHeadWidth: CGFloat?
    private var hasDedicatedBottomPeekSprite = false
    private var jsPeekBottomBezelY: CGFloat?
    private var hasDedicatedTopPeekSprite = false
    private var jsPeekTopBezelY: CGFloat?
    private var jsViewportWidth: CGFloat = 0
    private var jsViewportHeight: CGFloat = 0
    private var jsStageBottomOffset: CGFloat = 0
    private var petStageShiftX: CGFloat = 0
    private var lastSyncedEdgeLayoutSig: String = ""
    private var lastCursorEvalTime: TimeInterval = 0
    private var cursorWasNearPet = false
    private var cursorWasInsidePet = false
    private var cursorWasInsideModal = false

    // Pet Settings & Smooth Velocity-Coupled Roam state
    private var petScale: CGFloat = 1.0
    private var petOpacity: CGFloat = 1.0
    private var privacyBlur = false
    private var activePetId: String = "gemini-neko-tan"
    private var themeMode: String = "system"
    private var availablePets: [(id: String, name: String)] = [
        ("gemini-neko-tan", "双子猫娘 · 胖次狐Q版"),
        ("gemini-ichimaru", "星瞳呆毛 · Ichimaru Q版"),
        ("gemini-neko-pixel", "像素猫娘 · 胖次狐像素版"),
        ("gemini-ichimaru-pixel", "像素星瞳 · Ichimaru 像素版")
    ]
    private var alwaysOnTop = true
    private var roamEnabled = false
    private var roamScope: String = "fullscreen"
    private var completionChimeEnabled = false
    private var clipboardGuardEnabled = false
    private var ghostModeEnabled = false
    private var focusMinutes: Int = 0
    private var focusEndAtMs: Double = 0
    private var pendingSecretClipboardChangeCount: Int = -1
    private var pendingRedactedClipboardText: String?
    private var isInternalClipboardSwapActive = false
    private var focusNavigationGeneration: UInt64 = 0
    private let focusNavigationQueue = DispatchQueue(label: "dev.gemipulse.focus-nav", qos: .userInitiated)
    private var backgroundCelebrateRevertTimer: Timer?
    private var roamTimer: Timer?
    private var roamResumeTimer: Timer?
    private var roamDirection: CGFloat = 1.0
    private var roamFacingDir: Int = 1
    private var roamStartOrigin: NSPoint = .zero
    private var roamTargetOrigin: NSPoint = .zero
    private var roamFloatOrigin: NSPoint = .zero
    private var roamLastAppliedOrigin: NSPoint = .zero
    private var roamAccumulatedCommandDist: CGFloat = 0
    private var roamIgnoreHoverUntil: TimeInterval = 0
    private var roamCruiseSpeed: CGFloat = 62.0
    private var roamLegDuration: TimeInterval = 4.0
    private var roamLegElapsed: TimeInterval = 0
    private var roamLastTickTime: TimeInterval = 0
    private var roamCurrentSpeed: CGFloat = 0
    private var roamStallTicks: Int = 0
    private var lastWalkNotifiedDir = 0
    private var isNativeWalkActiveInJS = false

    // Edge-Peek ("Hide in Border & Poke Little Head Out") state
    private var edgePeekEnabled = true
    private var edgePeekIdleSec: TimeInterval = 35.0
    private var edgePeekSide: String?
    private var isApproachingEdgePeek = false
    private var isCuriousPeek = false
    private var edgePeekIdleTimer: Timer?
    private var edgePeekAnimTimer: Timer?
    private var edgePeekApproachSpeed: CGFloat = 0
    private var edgePeekLastTickTime: TimeInterval = 0
    private var edgePeekApproachStartTime: TimeInterval = 0
    private var edgePeekStallTicks: Int = 0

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

    private var isPointerHoveringPet: Bool {
        guard petPanel != nil else { return false }
        let mouse = NSEvent.mouseLocation
        return interactiveScreenRects().contains { $0.insetBy(dx: -2, dy: -2).contains(mouse) }
    }

    private var isRoamHoverPaused: Bool {
        ProcessInfo.processInfo.systemUptime >= roamIgnoreHoverUntil && isPointerHoveringPet
    }

    private var canStartOrResumeRoam: Bool {
        roamEnabled
            && edgePeekSide == nil
            && !isApproachingEdgePeek
            && !shouldSuspendPetActivity
            && !petPanel.isPopoverExpanded
            && !petPanel.isNativeDragging
            && !isThrowingPhysics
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
        setupMainMenu()
        setupSignalHandlers()
        setupStatusBarItem()
        setupPetPanel()
        setupModalWindow()
        setupInputAndPowerObservers()
        startParentWatchdogIfNeeded()
        startClipboardQuotaWatcher()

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
        stopEdgePeekTimers()
        stopThrowPhysics(notifyLanded: false)
        clipboardSyncTimer?.invalidate()
        clipboardSyncTimer = nil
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
            let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let isCmdW = mods == .command
                && (event.keyCode == 13 || event.charactersIgnoringModifiers?.lowercased() == "w")
            if isCmdW, self.modalWindow.isVisible, self.modalWindow.isKeyWindow {
                if self.isModalLoaded {
                    self.modalWebView.evaluateJavaScript("window.__agyModalHandleExitShortcut?.()", completionHandler: nil)
                } else {
                    self.hideModal()
                }
                return nil
            }
            if event.keyCode == 53 {
                if self.petPanel?.isPopoverExpanded == true {
                    self.collapsePetPopoverAtomically()
                    return nil
                }
            }
            return event
        }

        // Event-driven desktop pointer hit-testing, outside-click popover dismissal & nearby cursor gaze
        globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged, .leftMouseDown, .rightMouseDown]) { [weak self] event in
            let eventType = event.type
            Task { @MainActor in
                guard let self else { return }
                if eventType == .leftMouseDown || eventType == .rightMouseDown {
                    if self.petPanel?.isPopoverExpanded == true {
                        let mouse = NSEvent.mouseLocation
                        if !self.petPanel.frame.contains(mouse) {
                            self.collapsePetPopoverAtomically()
                        }
                    }
                    return
                }
                self.updateModalHoverFromGlobalCursor(NSEvent.mouseLocation)
                self.handleDesktopPointerMoved()
            }
        }
        localMouseMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] event in
            guard let self else { return event }
            if let win = event.window, win === self.modalWindow {
                if event.type == .mouseMoved && self.isModalLoaded {
                    self.cursorWasInsideModal = true
                    self.modalWebView?.dispatchWindowPointHover(event.locationInWindow, phase: "move")
                }
                if self.cursorWasInsidePet || self.cursorWasNearPet {
                    self.handleDesktopPointerMoved()
                }
                return event
            }
            self.updateModalHoverFromGlobalCursor(NSEvent.mouseLocation)
            self.handleDesktopPointerMoved()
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
            stopEdgePeekTimers()
            stopThrowPhysics(notifyLanded: false)
        } else {
            resumeRoamIfEligible(afterDelay: 0.6)
            scheduleEdgePeekIdleTimer()
        }

        if isPetLoaded && lastSuspendedSent != suspended {
            lastSuspendedSent = suspended
            let arg = suspended ? "true" : "false"
            petWebView.evaluateJavaScript("window.__agySetSuspended?.(\(arg))", completionHandler: nil)
        }
    }

    // MARK: - Transparent Window Click-Through, Drag Zones & Desktop Cursor Gaze

    private func convertWebRectsToScreen(_ webRects: [NSRect], in panelFrame: NSRect) -> [NSRect] {
        let vh = jsViewportHeight > 0 ? jsViewportHeight : panelFrame.height
        return webRects.map { r in
            NSRect(
                x: panelFrame.minX + r.origin.x,
                y: panelFrame.minY + (vh - r.origin.y - r.size.height),
                width: r.size.width,
                height: r.size.height
            )
        }
    }

    /// Unshifted character silhouette rect in AppKit bottom-left panel coordinates.
    private func unshiftedSpriteRectInPanel(forSize size: NSSize) -> NSRect {
        if let sb = jsSpriteBounds, jsViewportWidth > 0, jsViewportHeight > 0 {
            let dxCenter = (size.width - jsViewportWidth) / 2.0
            let bottomY = max(0.0, jsViewportHeight - sb.origin.y - sb.size.height)
            return NSRect(
                x: sb.origin.x + dxCenter,
                y: bottomY,
                width: max(40.0, sb.size.width),
                height: max(48.0, sb.size.height)
            )
        }
        let s = max(0.65, min(1.6, petScale))
        let w = 92.0 * s
        let h = 132.0 * s
        let footY = 10.0 * s
        return NSRect(x: (size.width - w) / 2.0, y: footY, width: w, height: h)
    }

    private func currentSpriteScreenRect(forFrame pf: NSRect? = nil) -> NSRect {
        let frame = pf ?? petPanel?.frame ?? .zero
        let sp = unshiftedSpriteRectInPanel(forSize: frame.size)
        return NSRect(
            x: frame.minX + sp.origin.x + petStageShiftX,
            y: frame.minY + sp.origin.y,
            width: sp.size.width,
            height: sp.size.height
        )
    }

    private func canStartNativeDrag(atScreenPoint mouseLoc: NSPoint) -> Bool {
        guard let panel = petPanel, panel.isVisible else { return false }
        let pf = panel.frame
        if !jsNoDragRects.isEmpty {
            let excluded = convertWebRectsToScreen(jsNoDragRects, in: pf)
            if excluded.contains(where: { $0.contains(mouseLoc) }) {
                return false
            }
        }
        if !jsDragRects.isEmpty {
            let dragZones = convertWebRectsToScreen(jsDragRects, in: pf)
            return dragZones.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(mouseLoc) })
        }
        return interactiveScreenRects().contains(where: { $0.insetBy(dx: -2, dy: -2).contains(mouseLoc) })
    }

    private func interactiveScreenRects() -> [NSRect] {
        guard let panel = petPanel else { return [] }
        let pf = panel.frame
        if !jsHitRects.isEmpty {
            return convertWebRectsToScreen(jsHitRects, in: pf)
        }
        return [currentSpriteScreenRect(forFrame: pf).insetBy(dx: -12, dy: -6)]
    }

    private func primaryStageScreenRect() -> NSRect {
        let rects = interactiveScreenRects()
        if let first = rects.first {
            return first
        }
        return currentSpriteScreenRect()
    }

    private func updatePetPanelClickThrough(mouseLoc: NSPoint = NSEvent.mouseLocation) {
        guard let panel = petPanel, panel.isVisible else { return }
        if ghostModeEnabled && !panel.isPopoverExpanded {
            if !panel.ignoresMouseEvents {
                panel.ignoresMouseEvents = true
            }
            return
        }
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
            if !shouldIgnore && isPetLoaded && (!NSApp.isActive || !panel.isKeyWindow) {
                petWebView?.dispatchScreenHover(screenPoint: mouseLoc, phase: "move", force: true)
            }
        }
    }

    private func updateModalHoverFromGlobalCursor(_ mouse: NSPoint) {
        guard let win = modalWindow, win.isVisible, isModalLoaded else {
            cursorWasInsideModal = false
            return
        }
        let inside = win.frame.contains(mouse)
        if inside {
            cursorWasInsideModal = true
            modalWebView?.dispatchScreenHover(screenPoint: mouse, phase: "move")
        } else if cursorWasInsideModal {
            cursorWasInsideModal = false
            modalWebView?.dispatchScreenHover(screenPoint: mouse, phase: "leave", force: true)
        }
    }

    private func handleDesktopPointerMoved() {
        guard !shouldSuspendPetActivity else { return }
        let mouse = NSEvent.mouseLocation
        updatePetPanelClickThrough(mouseLoc: mouse)

        let stageRect = primaryStageScreenRect()
        let isInsideStage = stageRect.insetBy(dx: -2, dy: -2).contains(mouse)
        if isInsideStage != cursorWasInsidePet {
            cursorWasInsidePet = isInsideStage
            if isPetLoaded && !petPanel.isPopoverExpanded && edgePeekSide == nil {
                let flag = isInsideStage ? "true" : "false"
                petWebView.evaluateJavaScript("window.__agyNativeStageHover?.(\(flag))", completionHandler: nil)
            }
            if isInsideStage && edgePeekSide == nil {
                if isApproachingEdgePeek {
                    cancelEdgePeekApproach()
                }
                scheduleEdgePeekIdleTimer()
            } else if !isInsideStage && edgePeekSide == nil {
                scheduleEdgePeekIdleTimer()
            }
        }
        if !isPointerHoveringPet && edgePeekSide == nil {
            resumeRoamIfEligible(afterDelay: 1.2)
        }

        guard isPetLoaded, !petPanel.isPopoverExpanded, !petPanel.isNativeDragging, !isApproachingEdgePeek else { return }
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

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit GemiPulse", action: #selector(handleQuitApp), keyEquivalent: "q").target = self
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    private func makeClipboardUserScript(bridgeName: String) -> WKUserScript {
        let source = """
        (function() {
          if (typeof window.__agyReadClipboard === 'function') return;
          const pending = new Map();
          let seq = 0;
          window.__agyResolveClipboard = function(reqId, text, alreadyAutoSynced) {
            const entry = pending.get(reqId);
            if (!entry) return;
            pending.delete(reqId);
            clearTimeout(entry.timer);
            if (alreadyAutoSynced) {
              entry.resolve({ text: typeof text === 'string' ? text : '', alreadyAutoSynced: true });
            } else {
              entry.resolve(typeof text === 'string' ? text : '');
            }
          };
          window.__agyReadClipboard = function() {
            return new Promise((resolve) => {
              const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(bridgeName);
              if (!bridge || typeof bridge.postMessage !== 'function') {
                resolve('');
                return;
              }
              const reqId = 'cb_' + (++seq);
              const timer = setTimeout(() => {
                if (pending.has(reqId)) {
                  pending.delete(reqId);
                  resolve('');
                }
              }, 5000);
              pending.set(reqId, { resolve, timer });
              try {
                bridge.postMessage({ action: 'readClipboard', requestId: reqId });
              } catch (e) {
                pending.delete(reqId);
                clearTimeout(timer);
                resolve('');
              }
            });
          };
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false)
    }

    // MARK: - Zero-Permission Clipboard Vision OCR & Auto Quota Sync (L1)

    nonisolated private static func looksLikeViewUsageText(_ raw: String) -> Bool {
        let lower = raw.lowercased()
        let hasPool = lower.contains("gemini") || lower.contains("claude")
        if !hasPool { return false }
        let hasPct = raw.range(
            of: #"\d+(?:\.\d+)?\s*%\s*(?:left|remaining|used|剩余|可用|已用)|(?:剩余|可用|已用)\s*\d+(?:\.\d+)?\s*%"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
        let hasLimit = lower.contains("limit") || lower.contains("resets in") || lower.contains("限额") || lower.contains("额度")
        return hasPct && hasLimit
    }

    nonisolated private static func recognizeViewUsageText(from cgImage: CGImage) -> String? {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["en-US", "zh-Hans"]
        request.usesLanguageCorrection = true

        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return nil
        }

        guard let observations = request.results, !observations.isEmpty else {
            return nil
        }

        // Collect top candidate with normalized box (Vision origin is bottom-left: larger midY = higher on screen)
        struct OcrItem {
            let text: String
            let minX: CGFloat
            let maxX: CGFloat
            let midY: CGFloat
        }
        var items: [OcrItem] = []
        items.reserveCapacity(observations.count)
        for obs in observations {
            guard let cand = obs.topCandidates(1).first else { continue }
            let trimmed = cand.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }
            // Drop per-item GemiPulse popover noise before row-merging so neighboring columns stay intact
            if trimmed.contains("GemiPulse") || trimmed.contains("已校准") || trimmed.contains("本地估算")
                || trimmed.contains("定制星灵") || trimmed.contains("打开 GemiPulse") {
                continue
            }
            let box = obs.boundingBox
            items.append(OcrItem(text: trimmed, minX: box.minX, maxX: box.maxX, midY: box.midY))
        }
        if items.isEmpty { return nil }

        // If this is a wide/full-screen screenshot, isolate the official View Usage popup column
        // using high-confidence anchor tokens ("Weekly limit", "5h limit", "% left", "Resets in").
        var anchorMinX: CGFloat = 1.0
        var anchorMaxX: CGFloat = 0.0
        var anchorMinY: CGFloat = 1.0
        var anchorMaxY: CGFloat = 0.0
        var anchorCount = 0
        for it in items {
            let lower = it.text.lowercased()
            let isCardAnchor =
                lower.contains("weekly limit") ||
                lower.contains("5h limit") ||
                lower.contains("resets in") ||
                it.text.range(of: #"\d+(?:\.\d+)?\s*%\s*(?:left|remaining|used|剩余|可用)"#, options: [.regularExpression, .caseInsensitive]) != nil
            if isCardAnchor {
                anchorMinX = min(anchorMinX, it.minX)
                anchorMaxX = max(anchorMaxX, it.maxX)
                anchorMinY = min(anchorMinY, it.midY)
                anchorMaxY = max(anchorMaxY, it.midY)
                anchorCount += 1
            }
        }
        if anchorCount >= 2 && anchorMaxX > anchorMinX {
            let padLeft: CGFloat = 0.04
            let padRight: CGFloat = 0.06
            let padBottom: CGFloat = 0.05
            let padTop: CGFloat = 0.16 // include "Usage" & "Gemini Models" headers above first limit row
            items = items.filter { it in
                it.minX >= (anchorMinX - padLeft) &&
                it.maxX <= (anchorMaxX + padRight) &&
                it.midY >= (anchorMinY - padBottom) &&
                it.midY <= (anchorMaxY + padTop)
            }
        }
        if items.isEmpty { return nil }

        // Group items sharing a horizontal row (within ±0.018 normalized Y) and sort top->bottom, left->right
        items.sort { a, b in
            if abs(a.midY - b.midY) > 0.018 { return a.midY > b.midY }
            return a.minX < b.minX
        }
        var rows: [[OcrItem]] = []
        for item in items {
            if var lastRow = rows.last, let anchor = lastRow.first, abs(anchor.midY - item.midY) <= 0.018 {
                lastRow.append(item)
                rows[rows.count - 1] = lastRow
            } else {
                rows.append([item])
            }
        }

        var lines: [String] = []
        var sawUsageSection = false
        for row in rows {
            let sortedRow = row.sorted { $0.minX < $1.minX }
            let joined = sortedRow.map(\.text).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
            if joined.isEmpty { continue }
            if joined.caseInsensitiveCompare("Usage") == .orderedSame {
                sawUsageSection = true
                lines.removeAll()
                lines.append(joined)
                continue
            }
            lines.append(joined)
        }

        let joinedAll = lines.joined(separator: "\n")
        if sawUsageSection || looksLikeViewUsageText(joinedAll) {
            return joinedAll
        }
        return nil
    }

    private func extractClipboardImageData() -> Data? {
        let pb = NSPasteboard.general
        if let png = pb.data(forType: .png), !png.isEmpty, png.count <= 32 * 1024 * 1024 {
            return png
        }
        if let tiff = pb.data(forType: .tiff), !tiff.isEmpty, tiff.count <= 64 * 1024 * 1024 {
            return tiff
        }
        return nil
    }

    nonisolated private static func decodeClipboardCGImage(from data: Data) -> CGImage? {
        guard let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let cg = CGImageSourceCreateImageAtIndex(src, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else {
            return nil
        }
        guard cg.width >= 140, cg.height >= 70, cg.width <= 4200, cg.height <= 3200 else {
            return nil
        }
        return cg
    }

    private func extractClipboardCGImage() -> CGImage? {
        if let rawData = extractClipboardImageData(), let cg = Self.decodeClipboardCGImage(from: rawData) {
            return cg
        }
        let pb = NSPasteboard.general
        guard let image = NSImage(pasteboard: pb) else { return nil }
        var rect = NSRect(origin: .zero, size: image.size)
        guard let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else {
            return nil
        }
        guard cg.width >= 140, cg.height >= 70, cg.width <= 4200, cg.height <= 3200 else {
            return nil
        }
        return cg
    }

    private func resolveClipboardScript(in webView: WKWebView?, reqId: String, text: String, alreadyAutoSynced: Bool = false) {
        guard let webView,
              let argsData = try? JSONSerialization.data(withJSONObject: [reqId, text, alreadyAutoSynced]),
              let argsJSON = String(data: argsData, encoding: .utf8) else {
            return
        }
        let script = "(function(){ const a = \(argsJSON); window.__agyResolveClipboard?.(a[0], a[1], a[2]); })()"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func handleReadClipboard(in webView: WKWebView?, payload: [String: Any]) {
        guard let reqId = payload["requestId"] as? String, !reqId.isEmpty, let webView else {
            return
        }
        let currentCount = NSPasteboard.general.changeCount
        if lastAutoSyncedChangeCount >= 0,
           currentCount == lastAutoSyncedChangeCount,
           let syncedAt = lastAutoSyncedAt,
           Date().timeIntervalSince(syncedAt) <= 15.0 {
            resolveClipboardScript(in: webView, reqId: reqId, text: "", alreadyAutoSynced: true)
            return
        }
        let plainText = NSPasteboard.general.string(forType: .string) ?? ""
        let trimmedText = plainText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedText.isEmpty && Self.looksLikeViewUsageText(trimmedText) {
            resolveClipboardScript(in: webView, reqId: reqId, text: plainText)
            return
        }
        if let cgImage = extractClipboardCGImage() {
            DispatchQueue.global(qos: .userInitiated).async { [weak self, weak webView] in
                let ocrText = Self.recognizeViewUsageText(from: cgImage) ?? ""
                let finalText = ocrText.isEmpty ? plainText : ocrText
                Task { @MainActor [weak self, weak webView] in
                    self?.resolveClipboardScript(in: webView, reqId: reqId, text: finalText)
                }
            }
            return
        }
        resolveClipboardScript(in: webView, reqId: reqId, text: plainText)
    }

    private func startClipboardQuotaWatcher() {
        lastPasteboardChangeCount = NSPasteboard.general.changeCount
        clipboardSyncTimer?.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.pollClipboardForQuotaSync()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        clipboardSyncTimer = timer
    }

    private static let secretRegexes: [NSRegularExpression] = {
        let patterns = [
            "\\bAIza[0-9A-Za-z_-]{35}\\b",
            "\\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\\b",
            "\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\\b",
            "\\bAKIA[0-9A-Z]{16}\\b",
            "\\bBearer\\s+eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b",
            "-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
        ]
        return patterns.compactMap { try? NSRegularExpression(pattern: $0, options: []) }
    }()

    private static func scanAndRedactClipboardText(_ text: String) -> (secretCount: Int, redacted: String, estTokens: Int) {
        var mutable = text
        var count = 0
        for re in secretRegexes {
            let fullRange = NSRange(mutable.startIndex..<mutable.endIndex, in: mutable)
            let matches = re.numberOfMatches(in: mutable, options: [], range: fullRange)
            if matches > 0 {
                count += matches
                mutable = re.stringByReplacingMatches(in: mutable, options: [], range: fullRange, withTemplate: "<REDACTED_SECRET>")
            }
        }
        var cjk = 0
        var other = 0
        for scalar in text.unicodeScalars {
            let v = scalar.value
            if (v >= 0x4E00 && v <= 0x9FFF) || (v >= 0x3400 && v <= 0x4DBF) ||
               (v >= 0x3040 && v <= 0x30FF) || (v >= 0xAC00 && v <= 0xD7AF) {
                cjk += 1
            } else {
                other += 1
            }
        }
        let estTokens = max(1, Int(ceil(Double(cjk) * 0.72 + Double(other) / 3.8)))
        return (count, mutable, estTokens)
    }

    private func pollClipboardForQuotaSync() {
        // P1-10: Never read pasteboard unless user explicitly opted into auto-sync or clipboard secret guard!
        guard (clipboardAutoSyncEnabled || clipboardGuardEnabled),
              !isInternalClipboardSwapActive,
              !isTerminating,
              !isScreenSleeping,
              !clipboardOcrInFlight,
              serverBaseURL != nil else {
            return
        }
        let pb = NSPasteboard.general
        let currentCount = pb.changeCount
        guard currentCount != lastPasteboardChangeCount else { return }
        lastPasteboardChangeCount = currentCount

        // P1-10: Skip password-manager concealed / transient clipboard entries immediately
        if let types = pb.types {
            let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
            let transient = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
            if types.contains(concealed) || types.contains(transient) {
                return
            }
        }

        // F08 (Opt-in): Lightweight clipboard secret & long-text token guard with O(1) UTF-16 early exit (P2-1)
        if clipboardGuardEnabled, let rawPlain = pb.string(forType: .string), rawPlain.utf16.count <= 500_000 {
            let trimmedPlain = rawPlain.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmedPlain.isEmpty && !Self.looksLikeViewUsageText(trimmedPlain) {
                let scan = Self.scanAndRedactClipboardText(rawPlain)
                if scan.secretCount > 0 {
                    pendingSecretClipboardChangeCount = currentCount
                    pendingRedactedClipboardText = scan.redacted
                    notifyPetClipboardAlert(kind: "secret", secretCount: scan.secretCount, estTokens: scan.estTokens)
                } else if trimmedPlain.utf16.count >= 8000 {
                    pendingSecretClipboardChangeCount = -1
                    pendingRedactedClipboardText = nil
                    notifyPetClipboardAlert(kind: "long_text", secretCount: 0, estTokens: scan.estTokens)
                }
            }
        }

        guard clipboardAutoSyncEnabled else { return }
        runClipboardQuotaSync(manual: false, changeCount: currentCount)
    }

    private func notifyPetClipboardAlert(kind: String, secretCount: Int, estTokens: Int) {
        guard isPetLoaded,
              let argsData = try? JSONSerialization.data(withJSONObject: [kind, secretCount, estTokens]),
              let argsJSON = String(data: argsData, encoding: .utf8) else {
            return
        }
        let script = "(function(){ const a = \(argsJSON); window.__agyOnClipboardAlert?.(a[0], a[1], a[2]); })()"
        petWebView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func handleRedactClipboardSecrets() {
        let pb = NSPasteboard.general
        let currentCount = pb.changeCount
        let redacted: String
        if currentCount == pendingSecretClipboardChangeCount, let cached = pendingRedactedClipboardText {
            redacted = cached
        } else if let plain = pb.string(forType: .string), !plain.isEmpty {
            let scan = Self.scanAndRedactClipboardText(plain)
            guard scan.secretCount > 0 else {
                notifyPetAutoSyncToast("剪贴板当前未检测到敏感密钥", isError: false)
                return
            }
            redacted = scan.redacted
        } else {
            return
        }
        pb.clearContents()
        pb.setString(redacted, forType: .string)
        lastPasteboardChangeCount = pb.changeCount
        pendingSecretClipboardChangeCount = -1
        pendingRedactedClipboardText = nil
        notifyPetAutoSyncToast("🛡️ 已就地脱敏剪贴板敏感凭证", isError: false)
    }

    private func runClipboardQuotaSync(manual: Bool, changeCount: Int? = nil) {
        guard let baseURL = serverBaseURL else { return }
        let effectiveChangeCount = changeCount ?? NSPasteboard.general.changeCount
        let plainText = (NSPasteboard.general.string(forType: .string) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !plainText.isEmpty && Self.looksLikeViewUsageText(plainText) {
            submitAutoCalibrateRawText(plainText, source: "clipboard_text", baseURL: baseURL, manual: manual, changeCount: effectiveChangeCount)
            return
        }
        if let rawImageData = extractClipboardImageData() {
            clipboardOcrInFlight = true
            DispatchQueue.global(qos: manual ? .userInitiated : .utility).async { [weak self] in
                let ocrText: String? = {
                    guard let cg = Self.decodeClipboardCGImage(from: rawImageData) else { return nil }
                    return Self.recognizeViewUsageText(from: cg)
                }()
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.clipboardOcrInFlight = false
                    if let text = ocrText, Self.looksLikeViewUsageText(text) {
                        self.submitAutoCalibrateRawText(text, source: "clipboard_ocr", baseURL: baseURL, manual: manual, changeCount: effectiveChangeCount)
                    } else if manual {
                        self.notifyPetAutoSyncToast("剪贴板图片未识别出官方 View Usage 额度", isError: true)
                    }
                }
            }
            return
        }
        guard let cgImage = extractClipboardCGImage() else {
            if manual {
                notifyPetAutoSyncToast("剪贴板未检测到 View Usage 文本或截图", isError: true)
            }
            return
        }
        clipboardOcrInFlight = true
        DispatchQueue.global(qos: manual ? .userInitiated : .utility).async { [weak self] in
            let ocrText = Self.recognizeViewUsageText(from: cgImage)
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.clipboardOcrInFlight = false
                if let text = ocrText, Self.looksLikeViewUsageText(text) {
                    self.submitAutoCalibrateRawText(text, source: "clipboard_ocr", baseURL: baseURL, manual: manual, changeCount: effectiveChangeCount)
                } else if manual {
                    self.notifyPetAutoSyncToast("剪贴板图片未识别出官方 View Usage 额度", isError: true)
                }
            }
        }
    }

    private func submitAutoCalibrateRawText(_ rawText: String, source: String, baseURL: URL, manual: Bool, changeCount: Int) {
        let sig = "\(source)|\(rawText.prefix(240))"
        if !manual && sig == lastAutoSyncedSignature {
            lastAutoSyncedChangeCount = changeCount
            lastAutoSyncedAt = Date()
            return
        }
        let url = baseURL.appendingPathComponent("api/quota/calibrate")
        let bodyObj: [String: Any] = ["rawText": rawText, "source": source]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: bodyObj) else { return }
        let req = authorizedRequest(url: url, method: "POST", body: bodyData)
        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard error == nil,
                  let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  (json["ok"] as? Bool) == true else {
                if manual {
                    Task { @MainActor [weak self] in
                        self?.notifyPetAutoSyncToast("额度同步失败，请稍后重试", isError: true)
                    }
                }
                return
            }
            let isDeduplicated = (json["deduplicated"] as? Bool) == true
            var summaryParts: [String] = []
            if let pools = json["pools"] as? [[String: Any]] {
                for p in pools {
                    guard (p["id"] as? String) == "gemini" else { continue }
                    if let fh = p["fiveHour"] as? [String: Any], let r5 = fh["remainingPct"] as? NSNumber {
                        summaryParts.append(String(format: "5h %.0f%%", r5.doubleValue))
                    }
                    if let wk = p["weekly"] as? [String: Any], let rw = wk["remainingPct"] as? NSNumber {
                        summaryParts.append(String(format: "周 %.0f%%", rw.doubleValue))
                    }
                }
            }
            let tag = source == "clipboard_ocr" ? "识图对齐" : "同步对齐"
            let msg: String
            if isDeduplicated {
                msg = "刚刚已自动对齐，无需重复校准"
            } else if summaryParts.isEmpty {
                msg = "已自动\(tag)官方额度 ✨"
            } else {
                msg = "已自动\(tag) · \(summaryParts.joined(separator: " / ")) ✨"
            }
            Task { @MainActor [weak self] in
                self?.lastAutoSyncedSignature = sig
                self?.lastAutoSyncedChangeCount = changeCount
                self?.lastAutoSyncedAt = Date()
                if !isDeduplicated || manual {
                    self?.notifyPetAutoSyncToast(msg, isError: false)
                }
            }
        }.resume()
    }

    private func notifyPetAutoSyncToast(_ message: String, isError: Bool) {
        guard isPetLoaded,
              let argsData = try? JSONSerialization.data(withJSONObject: [message, isError]),
              let argsJSON = String(data: argsData, encoding: .utf8) else {
            return
        }
        let script = "(function(){ const a = \(argsJSON); window.__agyOnAutoQuotaSynced?.(a[0], a[1]); })()"
        petWebView.evaluateJavaScript(script, completionHandler: nil)
    }

    @objc private func handleManualSyncFromClipboard() {
        runClipboardQuotaSync(manual: true)
    }

    @objc private func handleToggleClipboardAutoSync() {
        clipboardAutoSyncEnabled.toggle()
        UserDefaults.standard.set(clipboardAutoSyncEnabled, forKey: DefaultsKey.clipboardAutoSync)
        lastPasteboardChangeCount = NSPasteboard.general.changeCount
        statusItem?.menu = buildTrayMenu()
        notifyPetAutoSyncToast(
            clipboardAutoSyncEnabled ? "已开启截屏自动对齐官方额度 ✨" : "已暂停截屏自动对齐额度",
            isError: false
        )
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

    private func buildOpacitySubmenu() -> NSMenu {
        let submenu = NSMenu()
        let options: [(value: Double, title: String)] = [
            (1.0, "100%"),
            (0.85, "85%"),
            (0.70, "70%"),
            (0.50, "50%")
        ]
        for opt in options {
            let item = NSMenuItem(title: opt.title, action: #selector(handleSelectOpacity(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = NSNumber(value: opt.value)
            item.state = abs(Double(petOpacity) - opt.value) < 0.03 ? .on : .off
            submenu.addItem(item)
        }
        return submenu
    }

    private func buildRoamScopeSubmenu() -> NSMenu {
        let submenu = NSMenu()
        let options: [(scope: String, title: String)] = [
            ("fullscreen", "全屏自由漫步"),
            ("bottom", "仅底部巡逻"),
            ("notch", "刘海屏栖息")
        ]
        for opt in options {
            let item = NSMenuItem(title: opt.title, action: #selector(handleSelectRoamScope(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = opt.scope
            item.state = (roamScope == opt.scope) ? .on : .off
            submenu.addItem(item)
        }
        return submenu
    }

    private func buildFocusTimerSubmenu() -> NSMenu {
        let submenu = NSMenu()
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let activeFocus = focusMinutes > 0 && focusEndAtMs > nowMs
        let presets: [(minutes: Int, title: String)] = [
            (25, "开启 25 分钟番茄钟"),
            (45, "开启 45 分钟深度心流"),
            (0, activeFocus ? "取消当前心流计时" : "停止计时")
        ]
        for p in presets {
            let item = NSMenuItem(title: p.title, action: #selector(handleSelectFocusTimer(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = NSNumber(value: p.minutes)
            if p.minutes > 0 {
                item.state = (activeFocus && focusMinutes == p.minutes) ? .on : .off
            } else {
                item.isEnabled = activeFocus
            }
            submenu.addItem(item)
        }
        return submenu
    }

    private func buildSharedActionItems(into menu: NSMenu, includeConfigDir: Bool) {
        menu.addItem(makeMenuItem("打开 GemiPulse", action: #selector(handleOpenOverview)))
        let popoverItem = makeMenuItem(
            (petPanel?.isPopoverExpanded ?? false) ? "收起实时额度小窗" : "查看实时额度小窗",
            action: #selector(handleTogglePopover)
        )
        popoverItem.state = (petPanel?.isPopoverExpanded ?? false) ? .on : .off
        menu.addItem(popoverItem)
        menu.addItem(makeMenuItem("投喂香蕉星糖", action: #selector(handleFeedTreat)))
        let peekItem = makeMenuItem("躲进屏幕边探头", action: #selector(triggerEdgePeekNow))
        peekItem.state = (edgePeekSide != nil || isApproachingEdgePeek) ? .on : .off
        menu.addItem(peekItem)
        let focusItem = NSMenuItem(title: "🍅 心流专注计时", action: nil, keyEquivalent: "")
        focusItem.submenu = buildFocusTimerSubmenu()
        menu.addItem(focusItem)
        menu.addItem(makeMenuItem("星灵定制工坊", action: #selector(handleOpenStudio)))

        let switchItem = NSMenuItem(title: "切换星灵", action: nil, keyEquivalent: "")
        switchItem.submenu = buildPetSwitchSubmenu()
        menu.addItem(switchItem)

        let themeItem = NSMenuItem(title: "外观主题", action: nil, keyEquivalent: "")
        themeItem.submenu = buildThemeSubmenu()
        menu.addItem(themeItem)

        let opacityItem = NSMenuItem(title: "星灵透明度", action: nil, keyEquivalent: "")
        opacityItem.submenu = buildOpacitySubmenu()
        menu.addItem(opacityItem)

        menu.addItem(.separator())

        let blurItem = makeMenuItem("隐私打码模式", action: #selector(handleTogglePrivacyBlur))
        blurItem.state = privacyBlur ? .on : .off
        menu.addItem(blurItem)

        let ghostItem = makeMenuItem("👻 幽灵穿透锁", action: #selector(handleToggleGhostMode))
        ghostItem.state = ghostModeEnabled ? .on : .off
        menu.addItem(ghostItem)

        let chimeItem = makeMenuItem("🔔 完成轻星铃", action: #selector(handleToggleCompletionChime))
        chimeItem.state = completionChimeEnabled ? .on : .off
        menu.addItem(chimeItem)

        let guardItem = makeMenuItem("🛡️ 剪贴板密钥脱敏守卫", action: #selector(handleToggleClipboardGuard))
        guardItem.state = clipboardGuardEnabled ? .on : .off
        menu.addItem(guardItem)

        let roamItem = makeMenuItem("桌面漫步", action: #selector(handleToggleRoam))
        roamItem.state = roamEnabled ? .on : .off
        menu.addItem(roamItem)

        let roamScopeItem = NSMenuItem(title: "停靠 / 漫步范围", action: nil, keyEquivalent: "")
        roamScopeItem.submenu = buildRoamScopeSubmenu()
        menu.addItem(roamScopeItem)

        let topItem = makeMenuItem("窗口置顶", action: #selector(handleToggleAlwaysOnTop))
        topItem.state = alwaysOnTop ? .on : .off
        menu.addItem(topItem)

        menu.addItem(makeMenuItem(isSidecarAttached ? "隐藏星灵" : "显示/隐藏星灵", action: #selector(handleTogglePet)))
        menu.addItem(makeMenuItem("立即刷新", action: #selector(handleRefreshData)))
        menu.addItem(makeMenuItem("📋 剪贴板识图/文本对齐额度", action: #selector(handleManualSyncFromClipboard)))
        let autoSyncItem = makeMenuItem("截屏自动对齐官方额度", action: #selector(handleToggleClipboardAutoSync))
        autoSyncItem.state = clipboardAutoSyncEnabled ? .on : .off
        menu.addItem(autoSyncItem)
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
        petPanel.alphaValue = petOpacity
        petPanel.hasShadow = false
        petPanel.hidesOnDeactivate = false
        petPanel.isFloatingPanel = true
        petPanel.becomesKeyOnlyIfNeeded = true
        petPanel.isMovable = false
        petPanel.acceptsMouseMovedEvents = true

        petPanel.shouldStartNativeDragAtScreenPoint = { [weak self] mousePt in
            self?.canStartNativeDrag(atScreenPoint: mousePt) ?? true
        }
        petPanel.clampAndSnapOrigin = { [weak self] origin, size, snap in
            guard let self else { return origin }
            let centerPt = NSPoint(x: origin.x + size.width / 2.0 + self.petStageShiftX, y: origin.y + min(size.height / 2.0, 120.0))
            let screen = self.preferredScreen(forPoint: centerPt)
            let bezelPush: CGFloat = (!snap && !self.petPanel.isPopoverExpanded) ? 48.0 : 0.0
            var rect = self.clampedFrame(NSRect(origin: origin, size: size), within: screen, allowBezelPush: bezelPush)
            if snap, !self.petPanel.isPopoverExpanded, let vf = screen?.visibleFrame {
                let sp = self.unshiftedSpriteRectInPanel(forSize: size)
                let minX = vf.minX - sp.minX
                let maxX = vf.maxX - sp.maxX
                let minY = vf.minY - sp.minY
                let maxY = vf.maxY - sp.maxY
                let t = LayoutConst.edgeSnapThreshold
                if abs(rect.origin.x - minX) <= t { rect.origin.x = minX }
                else if abs(maxX - rect.origin.x) <= t { rect.origin.x = maxX }
                if abs(rect.origin.y - minY) <= t { rect.origin.y = minY }
                else if abs(maxY - rect.origin.y) <= t { rect.origin.y = maxY }
            }
            return rect.origin
        }
        petPanel.onMouseDown = { [weak self] in
            guard let self else { return }
            self.stopThrowPhysics(notifyLanded: false)
            if self.isApproachingEdgePeek {
                self.cancelEdgePeekApproach()
            }
            self.scheduleEdgePeekIdleTimer()
        }
        petPanel.onDragPhaseChanged = { [weak self] phase in
            guard let self else { return }
            let prevSide: String?
            if phase == "start" {
                prevSide = self.edgePeekSide
                self.pauseRoamForSuspension()
                if prevSide != nil {
                    self.detachFromEdgePeekForDrag(prevSide: prevSide)
                }
                self.notifyStepStop()
            } else {
                prevSide = nil
            }
            self.updatePetPanelClickThrough()
            guard self.isPetLoaded else { return }
            if phase == "start" {
                let prevArg = prevSide ?? ""
                self.petWebView.evaluateJavaScript("window.__agyNativeDrag?.('start', '\(prevArg)')", completionHandler: nil)
            } else if phase == "end" {
                self.petWebView.evaluateJavaScript("window.__agyNativeDrag?.('end', 260)", completionHandler: nil)
            }
        }
        petPanel.onDragMoved = { [weak self] in
            guard let self else { return }
            if self.petPanel.isPopoverExpanded && abs(self.petStageShiftX) > 0.5 {
                let screen = self.preferredScreen(forPoint: NSPoint(x: self.petPanel.frame.midX, y: self.petPanel.frame.minY + 90))
                if let vf = screen?.visibleFrame {
                    let popMargin = max(0.0, (self.petPanel.frame.width - LayoutConst.petPopoverCardWidth) / 2.0)
                    let minPopX = vf.minX - popMargin
                    let maxPopX = vf.maxX - self.petPanel.frame.width + popMargin
                    if self.petPanel.frame.origin.x > minPopX + 8 && self.petPanel.frame.origin.x < maxPopX - 8 {
                        self.petStageShiftX *= 0.85
                        if abs(self.petStageShiftX) < 1.0 { self.petStageShiftX = 0 }
                    }
                }
            }
            self.syncWebViewEdgeLayout()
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
        config.userContentController.addUserScript(makeClipboardUserScript(bridgeName: "petBridge"))
        config.userContentController.add(WeakScriptMessageHandler(target: self), name: "petBridge")

        petWebView = AlwaysHoverWKWebView(frame: NSRect(origin: .zero, size: initialFrame.size), configuration: config)
        petWebView.autoresizingMask = [.width, .height]
        petWebView.setValue(false, forKey: "drawsBackground")
        petWebView.underPageBackgroundColor = .clear
        petWebView.allowsMagnification = false
        petWebView.navigationDelegate = self
        petWebView.enablePetDropzone = true
        petWebView.registerForDraggedTypes([.fileURL, .png, .tiff, .string])
        petWebView.onDropHoverChanged = { [weak self] hovering in
            guard let self else { return }
            if hovering && self.edgePeekSide != nil {
                self.exitEdgePeek(animated: true)
            }
            if self.isPetLoaded {
                self.petWebView.evaluateJavaScript(
                    "window.__agyNativeDropHover?.(\(hovering ? "true" : "false"))",
                    completionHandler: nil
                )
            }
        }
        petWebView.onDropPayloadReceived = { [weak self] files, text, imageData in
            guard let self else { return false }
            return self.handlePetDropzonePayload(files: files, text: text, imageData: imageData)
        }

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
        modalWindow.acceptsMouseMovedEvents = true
        modalWindow.onEscapePressed = nil

        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(makeClipboardUserScript(bridgeName: "modalBridge"))
        config.userContentController.add(WeakScriptMessageHandler(target: self), name: "modalBridge")

        modalWebView = AlwaysHoverWKWebView(frame: NSRect(origin: .zero, size: initialFrame.size), configuration: config)
        modalWebView.autoresizingMask = [.width, .height]
        modalWebView.setValue(false, forKey: "drawsBackground")
        modalWebView.underPageBackgroundColor = .clear
        modalWebView.allowsMagnification = false
        modalWebView.navigationDelegate = self

        // Keep modalWebView as top sibling above native macOS 26 NSGlassEffectView (or NSVisualEffectView fallback)
        // so NSGlassEffectView's internal _NSCoreHostingView never sits over WKWebView or disrupts mouseMoved/hover.
        let rootContainer = NSView(frame: NSRect(origin: .zero, size: initialFrame.size))
        rootContainer.autoresizingMask = [.width, .height]
        rootContainer.wantsLayer = true
        rootContainer.layer?.cornerRadius = 14
        rootContainer.layer?.masksToBounds = true

        if #available(macOS 26.0, *) {
            let glassView = NSGlassEffectView(frame: rootContainer.bounds)
            glassView.autoresizingMask = [.width, .height]
            glassView.cornerRadius = 14
            glassView.style = .regular
            rootContainer.addSubview(glassView)
        } else {
            let effectView = NSVisualEffectView(frame: rootContainer.bounds)
            effectView.autoresizingMask = [.width, .height]
            effectView.material = .hudWindow
            effectView.blendingMode = .behindWindow
            effectView.state = .active
            rootContainer.addSubview(effectView)
        }

        modalWebView.frame = rootContainer.bounds
        rootContainer.addSubview(modalWebView)
        modalWindow.contentView = rootContainer
    }

    // MARK: - Drag-and-Throw Gravity Physics + Edge Perching

    private func handlePetDragReleased(origin: NSPoint, vx: CGFloat, vy: CGFloat) {
        let releaseSpeed = hypot(vx, vy)
        let candidateFrame = NSRect(origin: origin, size: petPanel.frame.size)
        let spriteRect = currentSpriteScreenRect(forFrame: candidateFrame)
        let screen = preferredScreen(forPoint: NSPoint(x: spriteRect.midX, y: spriteRect.midY))

        // Issue #4B: Drag-into-bezel immediate snap for all 4 edges (left / right / top / bottom)
        if !petPanel.isPopoverExpanded, let sf = screen?.frame, let vf = screen?.visibleFrame {
            let pushLeft = sf.minX - spriteRect.minX
            let pushRight = spriteRect.maxX - sf.maxX
            let pushBottom = vf.minY - spriteRect.minY
            let pushTop = spriteRect.maxY - vf.maxY
            let nearLeft = (spriteRect.midX - sf.minX) <= LayoutConst.bezelPeekCenterNearEdge && vx <= 60
            let nearRight = (sf.maxX - spriteRect.midX) <= LayoutConst.bezelPeekCenterNearEdge && vx >= -60
            let nearBottom = (spriteRect.minY - vf.minY) <= 10 && vy <= -30
            let nearTop = (vf.maxY - spriteRect.midY) <= LayoutConst.bezelPeekCenterNearEdge && vy >= -60

            var candidates: [(side: String, score: CGFloat)] = []
            if pushLeft >= LayoutConst.bezelPeekDragThreshold || nearLeft {
                candidates.append(("left", max(pushLeft, LayoutConst.bezelPeekCenterNearEdge - (spriteRect.midX - sf.minX))))
            }
            if pushRight >= LayoutConst.bezelPeekDragThreshold || nearRight {
                candidates.append(("right", max(pushRight, LayoutConst.bezelPeekCenterNearEdge - (sf.maxX - spriteRect.midX))))
            }
            if (pushBottom >= 10 || nearBottom) && vy <= 40 {
                candidates.append(("bottom", max(pushBottom, 18 - max(0, spriteRect.minY - vf.minY))))
            }
            if (pushTop >= LayoutConst.bezelPeekDragThreshold || nearTop) && vy >= -40 {
                candidates.append(("top", max(pushTop, LayoutConst.bezelPeekCenterNearEdge - (vf.maxY - spriteRect.midY))))
            }

            if let best = candidates.max(by: { $0.score < $1.score }) {
                if isPetLoaded {
                    petWebView.evaluateJavaScript("window.__agyNativeDrag?.('end', 220)", completionHandler: nil)
                }
                enterEdgePeekImmediatelyOrSlide(side: best.side, on: screen)
                return
            }
        }

        if !petPanel.isPopoverExpanded && !shouldSuspendPetActivity {
            let spriteInPanel = unshiftedSpriteRectInPanel(forSize: petPanel.frame.size)
            let floorY = (screen?.visibleFrame.minY ?? 0) - spriteInPanel.minY
            let isAirborneAboveFloor = screen != nil && (origin.y > floorY + 20)
            let shouldGravityBounce =
                releaseSpeed > LayoutConst.throwSpeedThreshold ||
                (isAirborneAboveFloor && roamScope != "notch")
            if shouldGravityBounce {
                startThrowPhysics(vx: vx, vy: vy)
                return
            }
        }

        var finalOrigin = origin
        if let clamp = petPanel.clampAndSnapOrigin {
            finalOrigin = clamp(finalOrigin, petPanel.frame.size, true)
        }
        petPanel.setFrameOrigin(finalOrigin)
        savePetOrigin()
        syncWebViewEdgeLayout()
        updatePetPanelClickThrough()
        scheduleEdgePeekIdleTimer()
        resumeRoamIfEligible(afterDelay: 1.2)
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

        if isPetLoaded {
            if abs(cvx) > 30 {
                petWebView.evaluateJavaScript("window.__agyNativeFlip?.(\(cvx < 0 ? "true" : "false"))", completionHandler: nil)
            }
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
        notifyStepStop()
        if wasThrowing {
            savePetOrigin()
            updatePetPanelClickThrough()
            if notifyLanded {
                if isPetLoaded {
                    let impact = max(240, Int(impactSpeed))
                    petWebView.evaluateJavaScript("window.__agyNativeDrag?.('end', \(impact))", completionHandler: nil)
                }
                resumeRoamIfEligible(afterDelay: 1.2)
            }
        }
    }

    private func stepThrowPhysics() {
        guard isThrowingPhysics, !shouldSuspendPetActivity else {
            stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
            return
        }

        let now = ProcessInfo.processInfo.systemUptime
        var frame = petPanel.frame
        let spriteInPanel = unshiftedSpriteRectInPanel(forSize: frame.size)
        let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.minY + spriteInPanel.midY))
        guard let vf = screen?.visibleFrame else {
            stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
            return
        }

        let minX = vf.minX - spriteInPanel.minX
        let maxX = max(minX, vf.maxX - spriteInPanel.maxX)
        let floorY = vf.minY - spriteInPanel.minY
        let ceilY = max(floorY, vf.maxY - spriteInPanel.maxY)

        if now - throwStartTime > 6.0 {
            frame.origin = NSPoint(x: min(max(frame.origin.x, minX), maxX), y: floorY)
            petPanel.setFrameOrigin(frame.origin)
            syncWebViewEdgeLayout()
            stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
            scheduleEdgePeekIdleTimer()
            return
        }

        let dt = CGFloat(min(0.034, max(0.004, now - throwLastTickTime)))
        throwLastTickTime = now

        // Gravity + air resistance + full 4-border elastic bounce settling onto screen bottom edge
        throwVelocity.dy += LayoutConst.gravity * dt
        let dragFactorX = CGFloat(pow(0.988, Double(dt * 60.0)))
        let dragFactorY = CGFloat(pow(0.995, Double(dt * 60.0)))
        throwVelocity.dx *= dragFactorX
        throwVelocity.dy *= dragFactorY

        var nextX = frame.origin.x + throwVelocity.dx * dt
        var nextY = frame.origin.y + throwVelocity.dy * dt

        // Ceiling elastic bounce
        if nextY >= ceilY {
            nextY = ceilY
            let ceilImpact = abs(throwVelocity.dy)
            peakThrowImpactSpeed = max(peakThrowImpactSpeed, ceilImpact)
            throwVelocity.dy = -ceilImpact * 0.48
        }

        // Left / Right screen border bank-bounce (continue arcing under gravity down to screen bottom)
        if nextX <= minX || nextX >= maxX {
            let hitLeft = nextX <= minX
            nextX = hitLeft ? minX : maxX
            let wallImpact = hypot(throwVelocity.dx, throwVelocity.dy)
            peakThrowImpactSpeed = max(peakThrowImpactSpeed, wallImpact)
            throwVelocity.dx = (hitLeft ? abs(throwVelocity.dx) : -abs(throwVelocity.dx)) * 0.58
            if isPetLoaded {
                let inwardDir = hitLeft ? 1 : -1
                petWebView.evaluateJavaScript("window.__agyNativeFlip?.(\(inwardDir < 0 ? "true" : "false"))", completionHandler: nil)
            }
        }

        // Bottom screen edge bounce & settle (0pt flush at shoes!)
        if nextY <= floorY {
            nextY = floorY
            let floorImpact = abs(throwVelocity.dy)
            peakThrowImpactSpeed = max(peakThrowImpactSpeed, floorImpact)

            if floorImpact > 165 {
                throwVelocity.dy = floorImpact * 0.38
                throwVelocity.dx *= 0.78
                if isPetLoaded {
                    petWebView.evaluateJavaScript("window.__agyNativeBounce?.(\(Int(floorImpact)))", completionHandler: nil)
                }
            } else {
                throwVelocity.dy = 0
                throwVelocity.dx *= 0.80
                if abs(throwVelocity.dx) < 20 {
                    frame.origin = NSPoint(x: nextX, y: floorY)
                    petPanel.setFrameOrigin(frame.origin)
                    syncWebViewEdgeLayout()
                    stopThrowPhysics(notifyLanded: true, impactSpeed: peakThrowImpactSpeed)
                    scheduleEdgePeekIdleTimer()
                    return
                }
            }
        }

        frame.origin = NSPoint(x: nextX, y: nextY)
        petPanel.setFrameOrigin(frame.origin)
        syncWebViewEdgeLayout()
        if isPetLoaded {
            let script = String(format: "window.__agyNativeDragMove?.(%.1f, %.1f)", Double(throwVelocity.dx), Double(throwVelocity.dy))
            petWebView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    // MARK: - Screen & Geometry Helpers (True 0pt Visual Sprite Clamping)

    private func preferredScreen(forPoint point: NSPoint? = nil) -> NSScreen? {
        if let point {
            if let containing = NSScreen.screens.first(where: { $0.frame.contains(point) }) {
                return containing
            }
            // Nearest screen fallback when overhanging a border
            let nearest = NSScreen.screens.min(by: { a, b in
                let da = hypot(max(0, max(a.frame.minX - point.x, point.x - a.frame.maxX)),
                               max(0, max(a.frame.minY - point.y, point.y - a.frame.maxY)))
                let db = hypot(max(0, max(b.frame.minX - point.x, point.x - b.frame.maxX)),
                               max(0, max(b.frame.minY - point.y, point.y - b.frame.maxY)))
                return da < db
            })
            if let nearest { return nearest }
        }
        return NSScreen.main ?? NSScreen.screens.first
    }

    private func defaultPetOrigin(forSize size: NSSize, on screen: NSScreen?) -> NSPoint {
        guard let vf = screen?.visibleFrame else {
            return NSPoint(x: 900, y: LayoutConst.petMargin)
        }
        let sp = unshiftedSpriteRectInPanel(forSize: size)
        let x = vf.maxX - sp.maxX - LayoutConst.petMargin
        let y = vf.minY - sp.minY + 8.0
        return NSPoint(x: x, y: y)
    }

    private func clampedFrame(_ frame: NSRect, within screen: NSScreen?, allowBezelPush: CGFloat = 0) -> NSRect {
        guard let vf = screen?.visibleFrame else { return frame }
        var result = frame
        result.size.width = min(result.size.width, vf.width)
        result.size.height = min(result.size.height, vf.height)

        if petPanel != nil && petPanel.isPopoverExpanded {
            let popMargin = max(0.0, (result.size.width - LayoutConst.petPopoverCardWidth) / 2.0)
            let minX = vf.minX - popMargin
            let maxX = max(minX, vf.maxX - result.size.width + popMargin)
            let sp = unshiftedSpriteRectInPanel(forSize: result.size)
            let minY = vf.minY - sp.minY
            let maxY = max(minY, vf.maxY - result.size.height)
            result.origin.x = min(max(result.origin.x, minX), maxX)
            result.origin.y = min(max(result.origin.y, minY), maxY)
            return result
        }

        let sp = unshiftedSpriteRectInPanel(forSize: result.size)
        let sf = screen?.frame ?? vf
        let leftBound = allowBezelPush > 0 ? (sf.minX - sp.minX - allowBezelPush) : (vf.minX - sp.minX)
        let rightBound = allowBezelPush > 0 ? (sf.maxX - sp.maxX + allowBezelPush) : (vf.maxX - sp.maxX)
        let bottomBound = allowBezelPush > 0 ? (sf.minY - sp.minY - allowBezelPush) : (vf.minY - sp.minY)
        let topBound = max(bottomBound, allowBezelPush > 0 ? (sf.maxY - sp.maxY + allowBezelPush) : (vf.maxY - sp.maxY))

        result.origin.x = min(max(result.origin.x, leftBound), max(leftBound, rightBound))
        result.origin.y = min(max(result.origin.y, bottomBound), topBound)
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
            let probeCenter = NSPoint(x: savedOrigin.x + size.width / 2.0, y: savedOrigin.y + size.height / 2.0)
            let screen = preferredScreen(forPoint: probeCenter)
            return clampedFrame(NSRect(origin: savedOrigin, size: size), within: screen)
        }
        let screen = preferredScreen()
        return clampedFrame(
            NSRect(origin: defaultPetOrigin(forSize: size, on: screen), size: size),
            within: screen
        )
    }

    private func centeredModalFrame() -> NSRect {
        let probePt = petPanel.map { NSPoint(x: $0.frame.midX + petStageShiftX, y: $0.frame.midY) }
        let screen = preferredScreen(forPoint: probePt)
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
        guard edgePeekSide == nil else { return }
        let defaults = UserDefaults.standard
        let normalizedX = petPanel.frame.midX + petStageShiftX - collapsedPetSize().width / 2.0
        defaults.set(Double(normalizedX), forKey: DefaultsKey.petOriginX)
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
        fetchPetSettingsFromServer()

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
            lastSyncedEdgeLayoutSig = ""
            syncActivitySuspensionState()
            syncWebViewEdgeLayout(force: true)
            updatePetPanelClickThrough()
            scheduleEdgePeekIdleTimer()
        } else if webView === modalWebView {
            isModalLoaded = true
            modalWindow.invalidateShadow()
            if modalWindow.isVisible {
                modalWindow.makeFirstResponder(modalWebView)
            }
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

    private func decodeRectList(_ raw: Any?) -> [NSRect] {
        guard let items = raw as? [[String: Any]] else { return [] }
        return items.compactMap { item in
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

    private func parseHitRects(from payload: [String: Any]) {
        if let vwNum = payload["viewportWidth"] as? NSNumber {
            jsViewportWidth = max(0, CGFloat(vwNum.doubleValue))
        }
        if let vhNum = payload["viewportHeight"] as? NSNumber {
            jsViewportHeight = max(0, CGFloat(vhNum.doubleValue))
        }
        if payload["hitRects"] != nil {
            jsHitRects = decodeRectList(payload["hitRects"])
        }
        if payload["dragRects"] != nil {
            jsDragRects = decodeRectList(payload["dragRects"])
        }
        if payload["noDragRects"] != nil {
            jsNoDragRects = decodeRectList(payload["noDragRects"])
        }
        if let sb = payload["spriteBounds"] as? [String: Any],
           let x = (sb["x"] as? NSNumber)?.doubleValue,
           let y = (sb["y"] as? NSNumber)?.doubleValue,
           let w = (sb["width"] as? NSNumber)?.doubleValue,
           let h = (sb["height"] as? NSNumber)?.doubleValue,
           w > 0, h > 0 {
            jsSpriteBounds = NSRect(x: x, y: y, width: w, height: h)
            jsStageBottomOffset = max(0, CGFloat((sb["stageBottomOffset"] as? NSNumber)?.doubleValue ?? 0))
            hasDedicatedPeekSprite = (sb["hasDedicatedPeek"] as? Bool) ?? false
            let pb = sb["peekBounds"] as? [String: Any]
            hasDedicatedBottomPeekSprite = (sb["hasDedicatedBottomPeek"] as? Bool)
                ?? (pb?["hasDedicatedBottomPeek"] as? Bool)
                ?? (payload["hasDedicatedBottomPeek"] as? Bool)
                ?? false
            hasDedicatedTopPeekSprite = (sb["hasDedicatedTopPeek"] as? Bool)
                ?? (pb?["hasDedicatedTopPeek"] as? Bool)
                ?? (payload["hasDedicatedTopPeek"] as? Bool)
                ?? false
            if let pb {
                jsPeekRightBezelX = (pb["rightEdgeBezelX"] as? NSNumber).map { CGFloat($0.doubleValue) }
                jsPeekLeftBezelX = (pb["leftEdgeBezelX"] as? NSNumber).map { CGFloat($0.doubleValue) }
                jsPeekVisibleHeadWidth = (pb["visibleHeadWidth"] as? NSNumber).map { CGFloat($0.doubleValue) }
                jsPeekBottomBezelY = ((pb["peekBottomBezelY"] ?? pb["bottomEdgeBezelY"]) as? NSNumber).map { CGFloat($0.doubleValue) }
                jsPeekTopBezelY = ((pb["peekTopBezelY"] ?? pb["topEdgeBezelY"]) as? NSNumber).map { CGFloat($0.doubleValue) }
            } else {
                jsPeekRightBezelX = nil
                jsPeekLeftBezelX = nil
                jsPeekVisibleHeadWidth = nil
                jsPeekBottomBezelY = nil
                jsPeekTopBezelY = nil
            }
            if jsPeekBottomBezelY == nil,
               let bottomY = ((sb["peekBottomBezelY"] ?? payload["peekBottomBezelY"]) as? NSNumber) {
                jsPeekBottomBezelY = CGFloat(bottomY.doubleValue)
            }
            if jsPeekTopBezelY == nil,
               let topY = ((sb["peekTopBezelY"] ?? payload["peekTopBezelY"]) as? NSNumber) {
                jsPeekTopBezelY = CGFloat(topY.doubleValue)
            }
        }
    }

    private func handlePetBridgeAction(_ action: String, payload: [String: Any]) {
        switch action {
        case "setPopoverOpen":
            let isOpen = (payload["open"] as? Bool) ?? false
            petPanel.isPopoverExpanded = isOpen
            if isOpen && (edgePeekSide != nil || isApproachingEdgePeek) {
                exitEdgePeek(animated: false)
            }
            if isOpen {
                edgePeekAnimTimer?.invalidate()
                edgePeekAnimTimer = nil
            }
            parseHitRects(from: payload)
            if isOpen {
                pauseRoamForSuspension()
                edgePeekIdleTimer?.invalidate()
                edgePeekIdleTimer = nil
            }
            if let scaleNum = payload["scale"] as? NSNumber {
                petScale = max(0.6, min(1.6, CGFloat(scaleNum.doubleValue)))
            }
            let defaultHeight = isOpen ? LayoutConst.petDefaultPopoverHeight : collapsedPetSize().height
            let requestedHeight = (payload["height"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? defaultHeight
            let targetWidth = isOpen ? LayoutConst.petExpandedWidth : collapsedPetSize().width
            if edgePeekSide == nil {
                resizePetPanelKeepingBottomOrigin(targetWidth: targetWidth, requestedHeight: requestedHeight)
            } else if let side = edgePeekSide, edgePeekAnimTimer == nil,
                      let screen = preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX, y: petPanel.frame.midY)) {
                let updatedOrigin = peekTargetOrigin(for: side, size: petPanel.frame.size, on: screen)
                if hypot(updatedOrigin.x - petPanel.frame.origin.x, updatedOrigin.y - petPanel.frame.origin.y) >= 1.0 {
                    petPanel.setFrameOrigin(updatedOrigin)
                }
            }
            syncWebViewEdgeLayout(force: true)
            updatePetPanelClickThrough()
            if !isOpen {
                scheduleEdgePeekIdleTimer()
                resumeRoamIfEligible(afterDelay: 1.2)
            }

        case "updateHitRects":
            parseHitRects(from: payload)
            if let side = edgePeekSide, edgePeekAnimTimer == nil,
               let screen = preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX, y: petPanel.frame.midY)) {
                let updatedOrigin = peekTargetOrigin(for: side, size: petPanel.frame.size, on: screen)
                if hypot(updatedOrigin.x - petPanel.frame.origin.x, updatedOrigin.y - petPanel.frame.origin.y) >= 1.0 {
                    petPanel.setFrameOrigin(updatedOrigin)
                }
            }
            syncWebViewEdgeLayout()
            updatePetPanelClickThrough()

        case "petActivity":
            if edgePeekSide == nil {
                scheduleEdgePeekIdleTimer()
            }

        case "setCuriousPeek":
            let nextCurious = (payload["curious"] as? Bool) ?? false
            var dedicatedChanged = false
            if let dedicated = payload["hasDedicatedPeek"] as? Bool, dedicated != hasDedicatedPeekSprite {
                hasDedicatedPeekSprite = dedicated
                dedicatedChanged = true
            }
            if let dedicatedBottom = payload["hasDedicatedBottomPeek"] as? Bool, dedicatedBottom != hasDedicatedBottomPeekSprite {
                hasDedicatedBottomPeekSprite = dedicatedBottom
                dedicatedChanged = true
            }
            if let dedicatedTop = payload["hasDedicatedTopPeek"] as? Bool, dedicatedTop != hasDedicatedTopPeekSprite {
                hasDedicatedTopPeekSprite = dedicatedTop
                dedicatedChanged = true
            }
            let curiousChanged = (nextCurious != isCuriousPeek)
            if curiousChanged {
                isCuriousPeek = nextCurious
            }
            if (curiousChanged || dedicatedChanged),
               let side = edgePeekSide, edgePeekAnimTimer == nil,
               let screen = preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX, y: petPanel.frame.midY)) {
                let nextOrigin = peekTargetOrigin(for: side, size: petPanel.frame.size, on: screen)
                animatePanelOrigin(to: nextOrigin, duration: 0.22, overshoot: 0.0, completion: nil)
            }

        case "enterEdgePeek":
            let side = (payload["side"] as? String) ?? "right"
            collapsePetPopoverAtomically()
            let screen = preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX + petStageShiftX, y: petPanel.frame.midY))
            enterEdgePeekImmediatelyOrSlide(side: side, on: screen)

        case "exitEdgePeek":
            let reason = (payload["reason"] as? String) ?? ""
            exitEdgePeek(animated: reason != "popover")

        case "resizePet":
            if let scaleNum = payload["scale"] as? NSNumber {
                petScale = max(0.6, min(1.6, CGFloat(scaleNum.doubleValue)))
            }
            if !petPanel.isPopoverExpanded && edgePeekSide == nil {
                let sz = collapsedPetSize()
                resizePetPanelKeepingBottomOrigin(targetWidth: sz.width, requestedHeight: sz.height)
                syncWebViewEdgeLayout(force: true)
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
            setRoamEnabled(enabled, exitEdgePeekIfActive: enabled)

        case "setRoamScope":
            let rawScope = (payload["value"] as? String) ?? (payload["roamScope"] as? String) ?? "fullscreen"
            setRoamScope(rawScope)

        case "dragMove":
            let dx = CGFloat((payload["deltaX"] as? NSNumber)?.doubleValue ?? 0)
            let dy = CGFloat((payload["deltaY"] as? NSNumber)?.doubleValue ?? 0)
            var frame = petPanel.frame
            frame.origin.x += dx
            frame.origin.y -= dy
            let screen = preferredScreen(forPoint: NSPoint(x: frame.midX + petStageShiftX, y: frame.midY))
            frame = clampedFrame(frame, within: screen)
            petPanel.setFrameOrigin(frame.origin)
            syncWebViewEdgeLayout()

        case "dragEnd":
            savePetOrigin()
            syncWebViewEdgeLayout()
            updatePetPanelClickThrough()
            scheduleEdgePeekIdleTimer()
            resumeRoamIfEligible(afterDelay: 1.2)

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

        case "readClipboard":
            handleReadClipboard(in: petWebView, payload: payload)

        case "activateAntigravityApp":
            let rawConvId = (payload["conversationId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawTitle = (payload["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawWorkspace = (payload["workspaceName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawCompletionKey = (payload["completionKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let sidecarDelivered = (payload["sidecarDelivered"] as? Bool) ?? false
            activateAntigravityHostApp(
                conversationId: (rawConvId?.isEmpty == false) ? rawConvId : nil,
                title: (rawTitle?.isEmpty == false) ? rawTitle : nil,
                workspaceName: (rawWorkspace?.isEmpty == false) ? rawWorkspace : nil,
                sidecarDelivered: sidecarDelivered,
                completionKey: (rawCompletionKey?.isEmpty == false) ? rawCompletionKey : nil
            )

        case "redactClipboardSecrets":
            handleRedactClipboardSecrets()

        case "notifyBackgroundAlert":
            let reason = (payload["reason"] as? String) ?? "done_success"
            let allowChime = (payload["allowChime"] as? Bool) ?? false
            handleBackgroundAlertNotification(reason: reason, allowChime: allowChime)

        case "setGhostMode":
            let enabled = (payload["value"] as? Bool) ?? (payload["ghostModeEnabled"] as? Bool) ?? false
            setGhostMode(enabled)

        default:
            break
        }
    }

    private func handleModalBridgeAction(_ action: String, payload: [String: Any]) {
        switch action {
        case "closeModal":
            hideModal()

        case "readClipboard":
            handleReadClipboard(in: modalWebView, payload: payload)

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

    private func syncWebViewEdgeLayout(force: Bool = false) {
        guard isPetLoaded, let panel = petPanel else { return }
        let pf = panel.frame
        let probePt = NSPoint(x: pf.midX + petStageShiftX, y: pf.minY + min(pf.height * 0.5, 110.0))
        let screen = preferredScreen(forPoint: probePt)
        let vf = screen?.visibleFrame ?? pf
        let visLeft = max(4.0, (vf.minX + 6.0) - pf.minX)
        let visRight = min(pf.width - 4.0, (vf.maxX - 6.0) - pf.minX)
        let sig = String(format: "%.1f|%.1f|%.1f", Double(petStageShiftX), Double(visLeft), Double(visRight))
        guard force || sig != lastSyncedEdgeLayoutSig else { return }
        lastSyncedEdgeLayoutSig = sig
        let script = String(
            format: "window.__agySyncEdgeLayout?.(%.1f, %.1f, %.1f)",
            Double(petStageShiftX),
            Double(visLeft),
            Double(visRight)
        )
        petWebView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func resizePetPanelKeepingBottomOrigin(targetWidth: CGFloat? = nil, requestedHeight: CGFloat) {
        var frame = petPanel.frame
        let anchorPetScreenX = frame.midX + petStageShiftX
        let newWidth = ceil(targetWidth ?? frame.size.width)
        let screen = preferredScreen(forPoint: NSPoint(x: anchorPetScreenX, y: frame.minY + 90.0))
        let sp = unshiftedSpriteRectInPanel(forSize: NSSize(width: newWidth, height: requestedHeight))

        let maxScreenHeight: CGFloat
        if let vf = screen?.visibleFrame {
            maxScreenHeight = max(LayoutConst.petCollapsedBaseHeight, min(vf.height, vf.maxY - max(vf.minY - sp.minY, frame.origin.y)))
        } else {
            maxScreenHeight = 640
        }
        let targetHeight = ceil(min(max(requestedHeight, LayoutConst.petMinHeight), maxScreenHeight))
        let idealOriginX = anchorPetScreenX - newWidth / 2.0

        frame.size = NSSize(width: newWidth, height: targetHeight)
        frame.origin.x = idealOriginX

        if petPanel.isPopoverExpanded, let vf = screen?.visibleFrame {
            // Keep #quotaPopover 100% inside visibleFrame while shifting .pet-stage so the pet stays anchored!
            let popMargin = max(0.0, (newWidth - LayoutConst.petPopoverCardWidth) / 2.0)
            let minX = vf.minX - popMargin
            let maxX = max(minX, vf.maxX - newWidth + popMargin)
            let clampedX = min(max(idealOriginX, minX), maxX)
            let maxShift = max(0.0, (newWidth - sp.width) / 2.0 - 2.0)
            petStageShiftX = min(max(anchorPetScreenX - (clampedX + newWidth / 2.0), -maxShift), maxShift)
            frame.origin.x = clampedX
            if frame.origin.y + targetHeight > vf.maxY {
                frame.origin.y = max(vf.minY - sp.minY, vf.maxY - targetHeight)
            }
        } else {
            petStageShiftX = 0
            frame = clampedFrame(frame, within: screen)
        }

        petPanel.setFrame(frame, display: true, animate: false)
    }

    // MARK: - Pet Settings, Edge-Peek & Smooth Velocity-Eased Roam Engine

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
                if !petPanel.isPopoverExpanded && edgePeekSide == nil {
                    let sz = collapsedPetSize()
                    resizePetPanelKeepingBottomOrigin(targetWidth: sz.width, requestedHeight: sz.height)
                    syncWebViewEdgeLayout(force: true)
                    updatePetPanelClickThrough()
                }
            }
        }
        if let ep = settings["edgePeekEnabled"] as? Bool {
            edgePeekEnabled = ep
            if !ep && (edgePeekSide != nil || isApproachingEdgePeek) {
                exitEdgePeek(animated: true)
            } else {
                scheduleEdgePeekIdleTimer()
            }
        }
        if let secNum = settings["edgePeekIdleSec"] as? NSNumber {
            edgePeekIdleSec = max(5.0, min(600.0, secNum.doubleValue))
            scheduleEdgePeekIdleTimer()
        }
        if let top = settings["alwaysOnTop"] as? Bool {
            setAlwaysOnTop(top)
        }
        if let roam = settings["roamEnabled"] as? Bool {
            setRoamEnabled(roam)
        }
        if let rawScope = settings["roamScope"] as? String {
            setRoamScope(rawScope)
        }
        if let blur = settings["privacyBlur"] as? Bool {
            privacyBlur = blur
        }
        if let opacityNum = settings["opacity"] as? NSNumber {
            let nextOpacity = clampedOpacity(opacityNum.doubleValue)
            if abs(nextOpacity - petOpacity) > 0.005 || abs((petPanel?.alphaValue ?? 1.0) - effectivePetAlpha(for: nextOpacity)) > 0.005 {
                setPetOpacity(nextOpacity, animated: true)
            }
        }
        if let chime = settings["completionChimeEnabled"] as? Bool {
            completionChimeEnabled = chime
        }
        if let cg = settings["clipboardGuardEnabled"] as? Bool {
            clipboardGuardEnabled = cg
            if cg {
                lastPasteboardChangeCount = NSPasteboard.general.changeCount
            }
        }
        if let ghost = settings["ghostModeEnabled"] as? Bool {
            setGhostMode(ghost)
        }
        if let fMin = settings["focusMinutes"] as? NSNumber {
            focusMinutes = max(0, min(180, fMin.intValue))
        }
        if let fEnd = settings["focusEndAtMs"] as? NSNumber {
            focusEndAtMs = max(0, fEnd.doubleValue)
        }
        refreshTrayMenu()
    }

    // MARK: - Edge-Peek ("Hide in Border & Poke Little Head Out") Engine

    private func stopEdgePeekTimers() {
        edgePeekIdleTimer?.invalidate()
        edgePeekIdleTimer = nil
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        backgroundCelebrateRevertTimer?.invalidate()
        backgroundCelebrateRevertTimer = nil
        if isApproachingEdgePeek {
            isApproachingEdgePeek = false
            notifyStepStop()
        }
    }

    private func cancelEdgePeekApproach() {
        guard isApproachingEdgePeek else { return }
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        isApproachingEdgePeek = false
        edgePeekApproachSpeed = 0
        notifyStepStop()
        refreshTrayMenu()
        resumeRoamIfEligible(afterDelay: 1.5)
    }

    private func scheduleEdgePeekIdleTimer() {
        edgePeekIdleTimer?.invalidate()
        edgePeekIdleTimer = nil
        guard edgePeekEnabled,
              !roamEnabled,
              edgePeekSide == nil,
              !isApproachingEdgePeek,
              !shouldSuspendPetActivity,
              petPanel != nil,
              !petPanel.isPopoverExpanded,
              !petPanel.isNativeDragging,
              !isThrowingPhysics else {
            return
        }
        // One-shot timer: 0 CPU wakeups while waiting for idle timeout!
        edgePeekIdleTimer = Timer.scheduledTimer(withTimeInterval: edgePeekIdleSec, repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.handleEdgePeekIdleTimeoutFired()
            }
        }
    }

    private func handleEdgePeekIdleTimeoutFired() {
        edgePeekIdleTimer = nil
        guard edgePeekEnabled,
              !roamEnabled,
              edgePeekSide == nil,
              !isApproachingEdgePeek,
              !shouldSuspendPetActivity,
              !petPanel.isPopoverExpanded,
              !petPanel.isNativeDragging,
              !isThrowingPhysics else {
            return
        }
        if primaryStageScreenRect().insetBy(dx: -4, dy: -4).contains(NSEvent.mouseLocation) {
            scheduleEdgePeekIdleTimer()
            return
        }
        let spriteRect = currentSpriteScreenRect()
        let screen = preferredScreen(forPoint: NSPoint(x: spriteRect.midX, y: spriteRect.midY))
        let nearestSide = nearestPeekSide(for: spriteRect, on: screen)
        startApproachAndEnterEdgePeek(side: nearestSide)
    }

    private func nearestPeekSide(for spriteRect: NSRect, on screen: NSScreen?) -> String {
        let sf = screen?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let vf = screen?.visibleFrame ?? sf
        let distances: [(side: String, dist: CGFloat)] = [
            ("left", max(0, spriteRect.minX - sf.minX)),
            ("right", max(0, sf.maxX - spriteRect.maxX)),
            ("bottom", max(0, spriteRect.minY - vf.minY)),
            ("top", max(0, vf.maxY - spriteRect.maxY)),
        ]
        return distances.min(by: { $0.dist < $1.dist })?.side ?? "right"
    }

    private func flushInsideScreenOrigin(for side: String, size: NSSize, on screen: NSScreen, inset: CGFloat = 0) -> NSPoint {
        let sf = screen.frame
        let vf = screen.visibleFrame
        let sp = unshiftedSpriteRectInPanel(forSize: size)
        var out = petPanel.frame.origin
        let minY = vf.minY - sp.minY
        let maxY = max(minY, vf.maxY - sp.maxY)
        out.y = min(max(out.y, minY), maxY)
        switch side {
        case "left":
            out.x = sf.minX - sp.minX + inset
        case "right":
            out.x = sf.maxX - sp.maxX - inset
        case "bottom":
            let minX = vf.minX - sp.minX + 8
            let maxX = max(minX, vf.maxX - sp.maxX - 8)
            out.x = min(max(out.x, minX), maxX)
            out.y = vf.minY - sp.minY + inset
        case "top":
            let minX = vf.minX - sp.minX + 8
            let maxX = max(minX, vf.maxX - sp.maxX - 8)
            out.x = min(max(out.x, minX), maxX)
            out.y = vf.maxY - sp.maxY - inset
        default:
            break
        }
        return out
    }

    private func peekTargetOrigin(for side: String, size: NSSize, on screen: NSScreen) -> NSPoint {
        let sf = screen.frame
        let vf = screen.visibleFrame
        let s = max(0.65, min(1.6, petScale))
        let curiousNudge: CGFloat = isCuriousPeek ? 8.0 : 0.0
        let sp = unshiftedSpriteRectInPanel(forSize: size)

        var y = petPanel.frame.origin.y
        let minSideY = vf.minY - sp.minY + 10.0
        let maxSideY = max(minSideY, vf.maxY - sp.maxY - 38.0)
        y = min(max(y, minSideY), maxSideY)

        switch side {
        case "right":
            if hasDedicatedPeekSprite {
                // peek.png is anchored flush at x=384 (bezelAnchorInPanel): paws grip 0pt flush on sf.maxX (~60.5pt visible),
                // and curious +8pt lean is anchored at x=384 in CSS so gripping paws never detach from the bezel!
                let bezelAnchorInPanel = jsPeekRightBezelX ?? ((size.width + 184.0 * s) / 2.0)
                return NSPoint(x: round(sf.maxX - bezelAnchorInPanel), y: round(y))
            } else {
                let tiltedTipInPanel = size.width * 0.5 - 36.0 * s
                let visiblePts = 56.0 * s + curiousNudge
                return NSPoint(x: round(sf.maxX - tiltedTipInPanel - visiblePts), y: round(y))
            }

        case "left":
            if hasDedicatedPeekSprite {
                let bezelAnchorInPanel = jsPeekLeftBezelX ?? ((size.width - 184.0 * s) / 2.0)
                return NSPoint(x: round(sf.minX - bezelAnchorInPanel), y: round(y))
            } else {
                let tiltedTipInPanel = size.width * 0.5 + 36.0 * s
                let visiblePts = 56.0 * s + curiousNudge
                return NSPoint(x: round(sf.minX - tiltedTipInPanel + visiblePts), y: round(y))
            }

        case "bottom":
            let minX = vf.minX - sp.minX + 12.0
            let maxX = max(minX, vf.maxX - sp.maxX - 12.0)
            let clampedX = min(max(petPanel.frame.origin.x, minX), maxX)
            if hasDedicatedBottomPeekSprite {
                // Anchor y=383 (gripping paws) 0pt flush onto the bottom bezel (sf.minY when Dock is hidden, vf.minY above visible Dock).
                // Curious lean uses CSS scale(1.08) at transform-origin: 50% 100% so paws never detach into mid-air!
                let vh = jsViewportHeight > 0 ? jsViewportHeight : size.height
                let bottomEdgeInPanel = jsPeekBottomBezelY.map { vh - $0 } ?? jsStageBottomOffset
                let bottomAnchorY = (vf.minY - sf.minY <= 8.0) ? sf.minY : vf.minY
                return NSPoint(x: round(clampedX), y: round(bottomAnchorY - bottomEdgeInPanel))
            }
            return NSPoint(x: round(clampedX), y: round(vf.minY - 4.0 + curiousNudge))

        case "top":
            let minX = vf.minX - sp.minX + 12.0
            let maxX = max(minX, vf.maxX - sp.maxX - 12.0)
            let clampedX = min(max(petPanel.frame.origin.x, minX), maxX)
            if hasDedicatedTopPeekSprite {
                // Anchor y=0 (top edge of peek_top.png) 0pt flush onto the physical top screen bezel sf.maxY (with statusBar level while perched on top).
                // Curious lean uses CSS scale(1.08) at transform-origin: 50% 0% so top anchor never detaches!
                let vh = jsViewportHeight > 0 ? jsViewportHeight : size.height
                let topEdgeInPanel = jsPeekTopBezelY.map { vh - $0 } ?? size.height
                let topAnchorY = alwaysOnTop ? sf.maxY : vf.maxY
                return NSPoint(x: round(clampedX), y: round(topAnchorY - topEdgeInPanel))
            }
            let stageH = 158.0 * s
            let headBottomInPanel = jsStageBottomOffset + max(0.0, stageH - sp.maxY)
            let visiblePts = 68.0 * s + curiousNudge
            return NSPoint(x: round(clampedX), y: round(vf.maxY - visiblePts - headBottomInPanel))

        default:
            return petPanel.frame.origin
        }
    }

    private func animatePanelOrigin(
        to target: NSPoint,
        duration: TimeInterval,
        overshoot: CGFloat = 0.0,
        completion: (@MainActor () -> Void)?
    ) {
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        let start = petPanel.frame.origin
        let dist = hypot(target.x - start.x, target.y - start.y)
        if dist < 0.8 || duration <= 0.01 {
            petPanel.setFrameOrigin(target)
            syncWebViewEdgeLayout()
            updatePetPanelClickThrough()
            completion?()
            return
        }
        let t0 = ProcessInfo.processInfo.systemUptime
        edgePeekAnimTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] timer in
            Task { @MainActor in
                guard let self else {
                    timer.invalidate()
                    return
                }
                let p = min(1.0, max(0.0, (ProcessInfo.processInfo.systemUptime - t0) / duration))
                let eased: CGFloat
                if overshoot > 0.01 {
                    let c1: Double = 1.70158 * Double(overshoot / 5.0)
                    let c3 = c1 + 1.0
                    let pm1 = p - 1.0
                    eased = CGFloat(1.0 + c3 * pm1 * pm1 * pm1 + c1 * pm1 * pm1)
                } else {
                    let inv = 1.0 - p
                    eased = CGFloat(1.0 - inv * inv * inv)
                }
                let nx = start.x + (target.x - start.x) * eased
                let ny = start.y + (target.y - start.y) * eased
                self.petPanel.setFrameOrigin(NSPoint(x: nx, y: ny))
                self.syncWebViewEdgeLayout()
                if p >= 1.0 {
                    timer.invalidate()
                    self.edgePeekAnimTimer = nil
                    self.petPanel.setFrameOrigin(target)
                    self.syncWebViewEdgeLayout()
                    self.updatePetPanelClickThrough()
                    completion?()
                }
            }
        }
    }

    private func enterEdgePeekImmediatelyOrSlide(side: String, on maybeScreen: NSScreen?) {
        let normSide = ["left", "right", "top", "bottom"].contains(side) ? side : "right"
        stopRoamTimers()
        stopThrowPhysics(notifyLanded: false)
        edgePeekIdleTimer?.invalidate()
        edgePeekIdleTimer = nil
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        isApproachingEdgePeek = false
        petStageShiftX = 0
        notifyStepStop()

        guard let screen = maybeScreen ?? preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX, y: petPanel.frame.midY)) else {
            return
        }

        edgePeekSide = normSide
        syncPetPanelLevel()
        refreshTrayMenu()
        if isPetLoaded {
            petWebView.evaluateJavaScript("window.__agySetEdgePeekState?.('\(normSide)', 'peeking')", completionHandler: nil)
        }
        let target = peekTargetOrigin(for: normSide, size: petPanel.frame.size, on: screen)
        animatePanelOrigin(to: target, duration: 0.26, overshoot: 0.0) { [weak self] in
            guard let self else { return }
            if let side = self.edgePeekSide,
               let latestScreen = self.preferredScreen(forPoint: NSPoint(x: self.petPanel.frame.midX, y: self.petPanel.frame.midY)) {
                let latestTarget = self.peekTargetOrigin(for: side, size: self.petPanel.frame.size, on: latestScreen)
                if hypot(latestTarget.x - self.petPanel.frame.origin.x, latestTarget.y - self.petPanel.frame.origin.y) >= 1.0 {
                    self.petPanel.setFrameOrigin(latestTarget)
                    self.syncWebViewEdgeLayout()
                }
            }
            self.updatePetPanelClickThrough()
        }
    }

    private func startApproachAndEnterEdgePeek(side: String) {
        let normSide = ["left", "right", "top", "bottom"].contains(side) ? side : "right"
        guard !shouldSuspendPetActivity else { return }
        collapsePetPopoverAtomically()
        stopRoamTimers()
        stopThrowPhysics(notifyLanded: false)
        edgePeekIdleTimer?.invalidate()
        edgePeekIdleTimer = nil
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        petStageShiftX = 0

        let spriteRect = currentSpriteScreenRect()
        guard let screen = preferredScreen(forPoint: NSPoint(x: spriteRect.midX, y: spriteRect.midY)) else { return }

        if normSide == "bottom" || normSide == "top" {
            enterEdgePeekImmediatelyOrSlide(side: normSide, on: screen)
            return
        }

        let borderOrigin = flushInsideScreenOrigin(for: normSide, size: petPanel.frame.size, on: screen, inset: 0)
        let totalDist = abs(borderOrigin.x - petPanel.frame.origin.x)
        if totalDist <= 10.0 {
            enterEdgePeekImmediatelyOrSlide(side: normSide, on: screen)
            return
        }

        isApproachingEdgePeek = true
        edgePeekApproachSpeed = 0
        let startUptime = ProcessInfo.processInfo.systemUptime
        edgePeekLastTickTime = startUptime
        edgePeekApproachStartTime = startUptime
        edgePeekStallTicks = 0
        refreshTrayMenu()

        let dir: CGFloat = borderOrigin.x >= petPanel.frame.origin.x ? 1.0 : -1.0
        let dirInt = dir >= 0 ? 1 : -1
        if isPetLoaded {
            lastWalkNotifiedDir = dirInt
            isNativeWalkActiveInJS = true
            petWebView.evaluateJavaScript("window.__agyNativeWalk?.(\(dirInt))", completionHandler: nil)
        }

        // Trot smoothly to the nearest border using velocity-coupled walk* gait, then slide into bezel!
        let cruiseSpeed = min(220.0, max(92.0, totalDist / 2.6))
        edgePeekAnimTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.stepEdgePeekApproach(
                    side: normSide,
                    borderOrigin: borderOrigin,
                    cruiseSpeed: cruiseSpeed,
                    dir: dir,
                    dirInt: dirInt
                )
            }
        }
    }

    private func stepEdgePeekApproach(
        side: String,
        borderOrigin: NSPoint,
        cruiseSpeed: CGFloat,
        dir: CGFloat,
        dirInt: Int
    ) {
        guard isApproachingEdgePeek, !shouldSuspendPetActivity, !petPanel.isPopoverExpanded else {
            cancelEdgePeekApproach()
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let dt = CGFloat(min(0.04, max(0.004, now - edgePeekLastTickTime)))
        edgePeekLastTickTime = now

        let oldOrigin = petPanel.frame.origin
        let rem = abs(borderOrigin.x - oldOrigin.x)
        let decel = min(1.0, max(0.32, rem / 36.0))
        let desiredSpeed = cruiseSpeed * decel
        let blend = CGFloat(1.0 - exp(-12.0 * Double(dt)))
        edgePeekApproachSpeed += (desiredSpeed - edgePeekApproachSpeed) * blend

        let stepMag = min(rem, edgePeekApproachSpeed * dt)
        let dx = dir * stepMag
        let nextX = oldOrigin.x + dx
        let nextY = oldOrigin.y + (borderOrigin.y - oldOrigin.y) * CGFloat(1.0 - exp(-6.0 * Double(dt)))
        petPanel.setFrameOrigin(NSPoint(x: nextX, y: nextY))

        let newOrigin = petPanel.frame.origin
        let actualDx = newOrigin.x - oldOrigin.x
        let actualDy = newOrigin.y - oldOrigin.y
        let actualDist = hypot(actualDx, actualDy)
        if actualDist <= 0.05 {
            edgePeekStallTicks += 1
        } else {
            edgePeekStallTicks = 0
        }

        if isPetLoaded {
            if actualDist > 0.05 {
                isNativeWalkActiveInJS = true
                let actualVx = CGFloat(dirInt) * (actualDist / dt)
                let script = String(
                    format: "window.__agyNativeStep?.(%.3f, %.2f, %d, %.3f)",
                    Double(actualDx),
                    Double(actualVx),
                    dirInt,
                    Double(actualDy)
                )
                petWebView.evaluateJavaScript(script, completionHandler: nil)
            } else {
                petWebView.evaluateJavaScript("window.__agyNativeStep?.(0, 0, 0, 0)", completionHandler: nil)
            }
        }

        if abs(borderOrigin.x - newOrigin.x) <= 2.5
            || (now - edgePeekApproachStartTime) > 3.2
            || edgePeekStallTicks >= 6 {
            edgePeekAnimTimer?.invalidate()
            edgePeekAnimTimer = nil
            isApproachingEdgePeek = false
            edgePeekStallTicks = 0
            notifyStepStop()
            let screen = preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX, y: petPanel.frame.midY))
            enterEdgePeekImmediatelyOrSlide(side: side, on: screen)
        }
    }

    private func detachFromEdgePeekForDrag(prevSide: String? = nil) {
        let capturedPrevSide = prevSide ?? edgePeekSide
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        edgePeekIdleTimer?.invalidate()
        edgePeekIdleTimer = nil
        isApproachingEdgePeek = false
        edgePeekSide = nil
        syncPetPanelLevel()
        refreshTrayMenu()
        if isPetLoaded {
            let prevArg = capturedPrevSide ?? ""
            petWebView.evaluateJavaScript("window.__agySetEdgePeekState?.(null, 'drag', '\(prevArg)')", completionHandler: nil)
        }
    }

    private func exitEdgePeek(animated: Bool) {
        let prevSide = edgePeekSide
        edgePeekAnimTimer?.invalidate()
        edgePeekAnimTimer = nil
        isApproachingEdgePeek = false
        edgePeekSide = nil
        syncPetPanelLevel()
        notifyStepStop()
        refreshTrayMenu()

        guard let side = prevSide else {
            scheduleEdgePeekIdleTimer()
            resumeRoamIfEligible(afterDelay: 1.2)
            return
        }

        if isPetLoaded {
            let phase = animated ? "popout" : "instant"
            petWebView.evaluateJavaScript("window.__agySetEdgePeekState?.(null, '\(phase)', '\(side)')", completionHandler: nil)
        }

        guard let screen = preferredScreen(forPoint: NSPoint(x: petPanel.frame.midX, y: petPanel.frame.midY)) else {
            scheduleEdgePeekIdleTimer()
            resumeRoamIfEligible(afterDelay: 1.2)
            return
        }

        let target = flushInsideScreenOrigin(for: side, size: petPanel.frame.size, on: screen, inset: 6.0)
        if animated {
            // 260ms bouncy pop-out spring hop back inside screen edge!
            animatePanelOrigin(to: target, duration: 0.26, overshoot: 5.0) { [weak self] in
                guard let self else { return }
                self.savePetOrigin()
                self.scheduleEdgePeekIdleTimer()
                self.resumeRoamIfEligible(afterDelay: 1.2)
            }
        } else {
            petPanel.setFrameOrigin(target)
            savePetOrigin()
            syncWebViewEdgeLayout(force: true)
            updatePetPanelClickThrough()
            scheduleEdgePeekIdleTimer()
            resumeRoamIfEligible(afterDelay: 1.2)
        }
    }

    @objc private func triggerEdgePeekNow() {
        collapsePetPopoverAtomically()
        if !petPanel.isVisible {
            petPanel.orderFrontRegardless()
            isPetPanelOccluded = false
            syncActivitySuspensionState()
        }
        if edgePeekSide != nil || isApproachingEdgePeek {
            exitEdgePeek(animated: true)
            return
        }
        let spriteRect = currentSpriteScreenRect()
        let screen = preferredScreen(forPoint: NSPoint(x: spriteRect.midX, y: spriteRect.midY))
        let side = nearestPeekSide(for: spriteRect, on: screen)
        startApproachAndEnterEdgePeek(side: side)
    }

    private func syncPetPanelLevel() {
        guard let panel = petPanel else { return }
        if alwaysOnTop && edgePeekSide == "top" {
            // Elevate cleanly above macOS menu bar ONLY while perched on the physical top bezel (sf.maxY)
            panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.mainMenuWindow)) + 1)
        } else {
            panel.level = alwaysOnTop ? .floating : .normal
        }
    }

    private func setAlwaysOnTop(_ enabled: Bool) {
        alwaysOnTop = enabled
        syncPetPanelLevel()
        refreshTrayMenu()
    }

    private func setRoamEnabled(_ enabled: Bool, exitEdgePeekIfActive: Bool? = nil) {
        let changed = (roamEnabled != enabled)
        roamEnabled = enabled
        if enabled {
            if let panel = petPanel, panel.isVisible {
                isPetPanelOccluded = !panel.occlusionState.contains(.visible)
            }
            if changed {
                // Grace window so clicking "桌面漫步" from the pet's right-click menu steps off immediately
                roamIgnoreHoverUntil = ProcessInfo.processInfo.systemUptime + 2.5
            }
            edgePeekIdleTimer?.invalidate()
            edgePeekIdleTimer = nil
            let shouldExitPeek = exitEdgePeekIfActive ?? changed
            if edgePeekSide != nil || isApproachingEdgePeek {
                if shouldExitPeek {
                    exitEdgePeek(animated: true)
                }
            } else if changed || (roamTimer == nil && roamResumeTimer == nil) {
                if !isRoamHoverPaused {
                    startRoamLeg()
                } else {
                    scheduleNextRoamLeg(afterDelay: 0.9, triggerPauseAction: false)
                }
            }
        } else {
            roamIgnoreHoverUntil = 0
            stopRoamTimers()
            if edgePeekEnabled && edgePeekSide == nil {
                scheduleEdgePeekIdleTimer()
            }
        }
        refreshTrayMenu()
    }

    private func notchPerchOrigin(forSize size: NSSize, on screen: NSScreen) -> NSPoint {
        let sf = screen.frame
        let vf = screen.visibleFrame
        let sp = unshiftedSpriteRectInPanel(forSize: size)
        var targetCenterX = sf.midX
        if #available(macOS 12.0, *) {
            let safeTop = screen.safeAreaInsets.top
            if safeTop > 0, let rightArea = screen.auxiliaryTopRightArea, rightArea.width > 40 {
                // Perch neatly along the right wing of the MacBook Notch without colliding with menu items
                targetCenterX = min(sf.maxX - 96.0, rightArea.minX + 36.0)
            }
        }
        let minX = vf.minX - sp.minX + 12.0
        let maxX = max(minX, vf.maxX - sp.maxX - 12.0)
        let originX = min(max(targetCenterX - sp.midX, minX), maxX)
        let vh = jsViewportHeight > 0 ? jsViewportHeight : size.height
        let topEdgeInPanel = jsPeekTopBezelY.map { vh - $0 } ?? size.height
        let topAnchorY = alwaysOnTop ? sf.maxY : vf.maxY
        return NSPoint(x: round(originX), y: round(topAnchorY - topEdgeInPanel))
    }

    private func perchOnNotchIfApplicable() {
        guard let panel = petPanel, !panel.isPopoverExpanded else { return }
        let screen = NSScreen.main ?? preferredScreen(forPoint: NSPoint(x: panel.frame.midX, y: panel.frame.midY)) ?? NSScreen.screens.first
        guard let screen else { return }
        stopRoamTimers()
        stopThrowPhysics(notifyLanded: false)
        let target = notchPerchOrigin(forSize: panel.frame.size, on: screen)
        petPanel.setFrameOrigin(NSPoint(x: target.x, y: panel.frame.origin.y))
        enterEdgePeekImmediatelyOrSlide(side: "top", on: screen)
    }

    private func setRoamScope(_ rawScope: String) {
        let nextScope: String
        if rawScope == "bottom" || rawScope == "notch" {
            nextScope = rawScope
        } else {
            nextScope = "fullscreen"
        }
        let changed = (roamScope != nextScope)
        roamScope = nextScope
        refreshTrayMenu()
        if nextScope == "notch" {
            if changed {
                perchOnNotchIfApplicable()
            }
            return
        }
        if changed && roamEnabled && roamTimer != nil {
            scheduleNextRoamLeg(afterDelay: 0.25, triggerPauseAction: false)
        }
    }

    private func resumeRoamIfEligible(afterDelay delaySec: TimeInterval = 1.2) {
        if roamScope == "notch" {
            if edgePeekSide == nil && !petPanel.isPopoverExpanded && !isPointerHoveringPet {
                perchOnNotchIfApplicable()
            }
            return
        }
        guard canStartOrResumeRoam else { return }
        guard roamTimer == nil, roamResumeTimer == nil else { return }
        guard !isRoamHoverPaused else { return }
        scheduleNextRoamLeg(afterDelay: delaySec, triggerPauseAction: false)
    }

    private func smoothStep01(_ x: Double) -> CGFloat {
        let t = max(0.0, min(1.0, x))
        return CGFloat(t * t * (3.0 - 2.0 * t))
    }

    private func pickFullscreenRoamTarget(
        from start: NSPoint,
        safeMinX: CGFloat,
        safeMaxX: CGFloat,
        safeMinY: CGFloat,
        safeMaxY: CGFloat
    ) -> NSPoint {
        let spanX = max(0, safeMaxX - safeMinX)
        let spanY = max(0, safeMaxY - safeMinY)
        let clampPt: (CGFloat, CGFloat) -> NSPoint = { x, y in
            NSPoint(
                x: min(max(x, safeMinX), safeMaxX),
                y: min(max(y, safeMinY), safeMaxY)
            )
        }

        var best = clampPt(start.x, start.y)
        var bestScore: CGFloat = -1.0

        for _ in 0..<10 {
            let styleRoll = Double.random(in: 0..<1)
            let candidate: NSPoint
            if styleRoll < 0.20 {
                // Occasional floor walk
                let dist = CGFloat.random(in: 180.0...520.0)
                let dir: CGFloat
                if start.x <= safeMinX + 40.0 { dir = 1.0 }
                else if start.x >= safeMaxX - 40.0 { dir = -1.0 }
                else { dir = Bool.random() ? 1.0 : -1.0 }
                let floorJitter = CGFloat.random(in: 0...min(24.0, spanY))
                candidate = clampPt(start.x + dir * dist, safeMinY + floorJitter)
            } else if styleRoll < 0.45 {
                // Horizontal glide at current altitude (±32pt)
                let dist = CGFloat.random(in: 180.0...540.0)
                let dir: CGFloat
                if start.x <= safeMinX + 40.0 { dir = 1.0 }
                else if start.x >= safeMaxX - 40.0 { dir = -1.0 }
                else { dir = Bool.random() ? 1.0 : -1.0 }
                let dy = CGFloat.random(in: -32.0...32.0)
                candidate = clampPt(start.x + dir * dist, start.y + dy)
            } else {
                // Diagonal cruise / mid-screen exploration
                let angle = CGFloat.random(in: 0...(2.0 * .pi))
                let dist = CGFloat.random(in: 180.0...560.0)
                var tx = start.x + cos(angle) * dist
                var ty = start.y + sin(angle) * dist
                if tx < safeMinX || tx > safeMaxX {
                    tx = start.x - cos(angle) * dist
                }
                if ty < safeMinY || ty > safeMaxY {
                    ty = start.y - sin(angle) * dist
                }
                candidate = clampPt(tx, ty)
            }

            let d = hypot(candidate.x - start.x, candidate.y - start.y)
            let inSweetSpot = (d >= 180.0 && d <= 560.0)
            let score = inSweetSpot ? (1000.0 + d) : d
            if score > bestScore {
                bestScore = score
                best = candidate
            }
            if inSweetSpot { break }
        }

        if hypot(best.x - start.x, best.y - start.y) < 40.0 && (spanX > 40.0 || spanY > 40.0) {
            let farX = (start.x - safeMinX) > (safeMaxX - start.x) ? safeMinX : safeMaxX
            let farY = (start.y - safeMinY) > (safeMaxY - start.y) ? safeMinY : safeMaxY
            best = clampPt(farX, farY)
        }
        return best
    }

    private func startRoamLeg() {
        roamResumeTimer?.invalidate()
        roamResumeTimer = nil
        edgePeekIdleTimer?.invalidate()
        edgePeekIdleTimer = nil
        guard canStartOrResumeRoam else { return }
        guard !isRoamHoverPaused else { return }
        guard roamTimer == nil else { return }

        let frame = petPanel.frame
        let sp = unshiftedSpriteRectInPanel(forSize: frame.size)
        let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.minY + sp.midY))
        roamStartOrigin = frame.origin
        roamFloatOrigin = frame.origin
        roamLastAppliedOrigin = frame.origin
        roamAccumulatedCommandDist = 0

        if roamScope == "fullscreen", let vf = screen?.visibleFrame {
            let safeMinX = vf.minX - sp.minX + 14.0
            let safeMaxX = max(safeMinX, vf.maxX - sp.maxX - 14.0)
            let safeMinY = vf.minY - sp.minY + 6.0
            let safeMaxY = max(safeMinY, vf.maxY - sp.maxY - 18.0)

            let target = pickFullscreenRoamTarget(
                from: frame.origin,
                safeMinX: safeMinX,
                safeMaxX: safeMaxX,
                safeMinY: safeMinY,
                safeMaxY: safeMaxY
            )
            roamTargetOrigin = target
            let legDx = target.x - frame.origin.x
            let legDy = target.y - frame.origin.y
            let totalDist = hypot(legDx, legDy)
            if totalDist < 12.0 {
                scheduleNextRoamLeg(afterDelay: 2.5, triggerPauseAction: false)
                return
            }

            if abs(legDx) >= 8.0 {
                roamFacingDir = legDx >= 0 ? 1 : -1
            }
            roamDirection = CGFloat(roamFacingDir)
            roamCruiseSpeed = CGFloat.random(in: 52.0...74.0)
            roamLegDuration = max(1.6, Double(totalDist / roamCruiseSpeed) + 0.65)

            if legDy > 40.0 && isPetLoaded {
                petWebView.evaluateJavaScript("window.__agyNativeRoamAction?.('hop')", completionHandler: nil)
            }
        } else {
            if let vf = screen?.visibleFrame {
                let minX = vf.minX - sp.minX
                let maxX = max(minX, vf.maxX - sp.maxX)
                let minY = vf.minY - sp.minY
                if frame.origin.x <= minX + 18.0 {
                    roamDirection = 1.0
                } else if frame.origin.x >= maxX - 18.0 {
                    roamDirection = -1.0
                } else {
                    roamDirection = Bool.random() ? 1.0 : -1.0
                }
                roamFacingDir = roamDirection >= 0 ? 1 : -1
                roamTargetOrigin = NSPoint(x: roamDirection > 0 ? maxX : minX, y: minY)
            } else {
                roamDirection = Bool.random() ? 1.0 : -1.0
                roamFacingDir = roamDirection >= 0 ? 1 : -1
            }
            roamCruiseSpeed = 62.0
            roamLegDuration = Double.random(in: 3.1...6.4)
        }

        roamLegElapsed = 0
        roamCurrentSpeed = 24.0
        roamStallTicks = 0
        roamLastTickTime = ProcessInfo.processInfo.systemUptime

        roamTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.stepRoam()
            }
        }
    }

    private func scheduleNextRoamLeg(afterDelay delaySec: TimeInterval? = nil, triggerPauseAction: Bool = false) {
        roamTimer?.invalidate()
        roamTimer = nil
        roamCurrentSpeed = 0
        notifyStepStop()
        if roamScope == "notch" {
            perchOnNotchIfApplicable()
            return
        }

        if triggerPauseAction && isPetLoaded && !isPointerHoveringPet && !shouldSuspendPetActivity && edgePeekSide == nil {
            if Double.random(in: 0..<1) < 0.55 {
                let actions = ["look", "hop", "yawn", "sit", "stretch", "wave"]
                if let picked = actions.randomElement() {
                    petWebView.evaluateJavaScript("window.__agyNativeRoamAction?.('\(picked)')", completionHandler: nil)
                }
            }
        }

        guard canStartOrResumeRoam else { return }
        roamResumeTimer?.invalidate()
        let pauseSec = delaySec ?? Double.random(in: 2.2...5.5)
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
        let needsReset = (lastWalkNotifiedDir != 0) || isNativeWalkActiveInJS
        lastWalkNotifiedDir = 0
        isNativeWalkActiveInJS = false
        if needsReset && isPetLoaded {
            petWebView.evaluateJavaScript("window.__agyNativeStep?.(0, 0, 0, 0); window.__agyNativeWalk?.(0);", completionHandler: nil)
        }
    }

    private func stepRoam() {
        guard canStartOrResumeRoam else {
            pauseRoamForSuspension()
            return
        }

        let now = ProcessInfo.processInfo.systemUptime
        let dt = min(0.05, max(0.004, now - roamLastTickTime))
        roamLastTickTime = now

        let isInsideStage = primaryStageScreenRect().insetBy(dx: -2, dy: -2).contains(NSEvent.mouseLocation)
        if isInsideStage != cursorWasInsidePet && !petPanel.isPopoverExpanded && edgePeekSide == nil {
            cursorWasInsidePet = isInsideStage
            if isPetLoaded {
                let flag = isInsideStage ? "true" : "false"
                petWebView.evaluateJavaScript("window.__agyNativeStageHover?.(\(flag))", completionHandler: nil)
            }
        }
        let pointerHoveringPet = isRoamHoverPaused

        var frame = petPanel.frame
        let prevFloatOrigin = roamFloatOrigin
        let sp = unshiftedSpriteRectInPanel(forSize: frame.size)
        let screen = preferredScreen(forPoint: NSPoint(x: frame.midX, y: frame.minY + sp.midY))
        guard let vf = screen?.visibleFrame else { return }

        let minX = vf.minX - sp.minX
        let maxX = max(minX, vf.maxX - sp.maxX)
        let minY = vf.minY - sp.minY
        let maxY = max(minY, vf.maxY - sp.maxY)

        if maxX - minX < 4.0 {
            roamStallTicks = 0
            savePetOrigin()
            scheduleNextRoamLeg(triggerPauseAction: false)
            return
        }

        let rampDuration: TimeInterval = 0.25
        let isFullscreen = (roamScope == "fullscreen")
        let remX = roamTargetOrigin.x - prevFloatOrigin.x
        let remY = roamTargetOrigin.y - prevFloatOrigin.y
        let remDist = hypot(remX, remY)

        let targetSpeed: CGFloat
        if pointerHoveringPet {
            // Smoothly decelerate to a polite stop when cursor hovers over her
            targetSpeed = 0
        } else {
            roamLegElapsed += dt
            let remaining = max(0.0, roamLegDuration - roamLegElapsed)
            let accelEase = max(0.35, smoothStep01(roamLegElapsed / rampDuration))
            let timeDecelEase = smoothStep01(remaining / rampDuration)
            if isFullscreen {
                let distDecelEase = max(0.18, smoothStep01(Double(remDist) / 48.0))
                targetSpeed = roamCruiseSpeed * min(accelEase, min(distDecelEase, timeDecelEase))
            } else {
                targetSpeed = roamCruiseSpeed * min(accelEase, timeDecelEase)
            }
        }

        let blend = CGFloat(1.0 - exp(-14.0 * dt))
        roamCurrentSpeed += (targetSpeed - roamCurrentSpeed) * blend

        if pointerHoveringPet && roamCurrentSpeed < 1.5 {
            roamCurrentSpeed = 0
            roamStallTicks = 0
            savePetOrigin()
            pauseRoamForSuspension()
            return
        }

        if !pointerHoveringPet {
            if isFullscreen && remDist <= 4.0 {
                roamStallTicks = 0
                savePetOrigin()
                scheduleNextRoamLeg(triggerPauseAction: true)
                return
            }
            if roamLegElapsed >= roamLegDuration && roamCurrentSpeed < 1.2 {
                roamStallTicks = 0
                savePetOrigin()
                scheduleNextRoamLeg(triggerPauseAction: true)
                return
            }
        }

        let desiredX: CGFloat
        let desiredY: CGFloat
        let nextFloatOrigin: NSPoint
        var hitBoundary = false

        if isFullscreen {
            if remDist <= 0.001 {
                roamStallTicks = 0
                savePetOrigin()
                scheduleNextRoamLeg(triggerPauseAction: true)
                return
            }
            let ux = remX / remDist
            let uy = remY / remDist
            let stepMag = min(remDist, roamCurrentSpeed * CGFloat(dt))
            desiredX = prevFloatOrigin.x + ux * stepMag
            desiredY = prevFloatOrigin.y + uy * stepMag

            let clampedX = min(max(desiredX, minX), maxX)
            let clampedY = min(max(desiredY, minY), maxY)
            if (ux < -0.01 && desiredX <= minX)
                || (ux > 0.01 && desiredX >= maxX)
                || (uy < -0.01 && desiredY <= minY)
                || (uy > 0.01 && desiredY >= maxY) {
                hitBoundary = true
            }
            nextFloatOrigin = NSPoint(x: clampedX, y: clampedY)
        } else {
            let vx = roamDirection * roamCurrentSpeed
            let dx = vx * CGFloat(dt)
            desiredX = prevFloatOrigin.x + dx
            let targetY = minY
            let rawNextY = abs(prevFloatOrigin.y - targetY) > 1.5
                ? prevFloatOrigin.y + (targetY - prevFloatOrigin.y) * CGFloat(1.0 - exp(-8.0 * dt))
                : targetY
            desiredY = min(max(rawNextY, minY), maxY)

            if (roamDirection < 0 && desiredX <= minX) || (roamDirection > 0 && desiredX >= maxX) {
                hitBoundary = true
                nextFloatOrigin = NSPoint(x: roamDirection < 0 ? minX : maxX, y: desiredY)
            } else {
                nextFloatOrigin = NSPoint(x: desiredX, y: desiredY)
            }
        }

        roamFloatOrigin = nextFloatOrigin
        frame.origin = NSPoint(x: round(nextFloatOrigin.x), y: round(nextFloatOrigin.y))

        if hitBoundary {
            petPanel.setFrameOrigin(frame.origin)
            roamLastAppliedOrigin = petPanel.frame.origin
            roamFloatOrigin = roamLastAppliedOrigin
            roamAccumulatedCommandDist = 0
            roamStallTicks = 0
            savePetOrigin()
            syncWebViewEdgeLayout()
            notifyStepStop()
            scheduleNextRoamLeg(triggerPauseAction: true)
            return
        }

        let floatDx = nextFloatOrigin.x - prevFloatOrigin.x
        let floatDy = nextFloatOrigin.y - prevFloatOrigin.y
        let floatDist = hypot(floatDx, floatDy)
        roamAccumulatedCommandDist += floatDist

        petPanel.setFrameOrigin(frame.origin)
        syncWebViewEdgeLayout()

        let newOrigin = petPanel.frame.origin
        let actualDx = newOrigin.x - roamLastAppliedOrigin.x
        let actualDy = newOrigin.y - roamLastAppliedOrigin.y
        let actualDist = hypot(actualDx, actualDy)

        if actualDist >= 0.5 {
            roamLastAppliedOrigin = newOrigin
            roamAccumulatedCommandDist = 0
            roamStallTicks = 0
        } else if !pointerHoveringPet && roamAccumulatedCommandDist >= 2.2 && actualDist < 0.08 {
            roamStallTicks += 1
            if roamStallTicks >= 3 {
                roamFloatOrigin = newOrigin
                roamLastAppliedOrigin = newOrigin
                roamAccumulatedCommandDist = 0
                roamStallTicks = 0
                savePetOrigin()
                notifyStepStop()
                scheduleNextRoamLeg(triggerPauseAction: false)
                return
            }
        }

        let dirInt = isFullscreen ? roamFacingDir : (roamDirection >= 0 ? 1 : -1)
        if isPetLoaded {
            if floatDist > 0.05 && roamStallTicks == 0 {
                if dirInt != lastWalkNotifiedDir {
                    lastWalkNotifiedDir = dirInt
                    isNativeWalkActiveInJS = true
                    petWebView.evaluateJavaScript("window.__agyNativeWalk?.(\(dirInt))", completionHandler: nil)
                }
                isNativeWalkActiveInJS = true
                let actualVx = CGFloat(dirInt) * (floatDist / CGFloat(dt))
                let stepScript = String(
                    format: "window.__agyNativeStep?.(%.3f, %.2f, %d, %.3f)",
                    Double(floatDx),
                    Double(actualVx),
                    dirInt,
                    Double(floatDy)
                )
                petWebView.evaluateJavaScript(stepScript, completionHandler: nil)
            } else if isNativeWalkActiveInJS || lastWalkNotifiedDir != 0 {
                petWebView.evaluateJavaScript("window.__agyNativeStep?.(0, 0, 0, 0)", completionHandler: nil)
            }
        }
    }

    // MARK: - Server API Sync

    private func clampedOpacity(_ value: Double) -> CGFloat {
        guard value.isFinite else { return 1.0 }
        return max(0.35, min(1.0, CGFloat(value)))
    }

    private func effectivePetAlpha(for baseOpacity: CGFloat) -> CGFloat {
        ghostModeEnabled ? min(baseOpacity, 0.45) : baseOpacity
    }

    private func setPetOpacity(_ nextOpacity: CGFloat, animated: Bool = true) {
        let clamped = max(0.35, min(1.0, nextOpacity))
        petOpacity = clamped
        guard let panel = petPanel else { return }
        let targetAlpha = effectivePetAlpha(for: clamped)
        if animated && abs(panel.alphaValue - targetAlpha) > 0.005 {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.18
                panel.animator().alphaValue = targetAlpha
            }
        } else {
            panel.alphaValue = targetAlpha
        }
        refreshTrayMenu()
    }

    private func setGhostMode(_ enabled: Bool) {
        let changed = (ghostModeEnabled != enabled)
        ghostModeEnabled = enabled
        if let panel = petPanel {
            let targetAlpha = effectivePetAlpha(for: petOpacity)
            if abs(panel.alphaValue - targetAlpha) > 0.005 {
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.18
                    panel.animator().alphaValue = targetAlpha
                }
            }
        }
        updatePetPanelClickThrough()
        if changed && isPetLoaded {
            petWebView.evaluateJavaScript("window.__agySetGhostMode?.(\(enabled ? "true" : "false"))", completionHandler: nil)
        }
        refreshTrayMenu()
    }

    private func isAntigravityFrontmost() -> Bool {
        guard let front = NSWorkspace.shared.frontmostApplication else { return false }
        if front.bundleIdentifier == "com.google.antigravity" {
            return true
        }
        return front.activationPolicy == .regular && front.localizedName == "Antigravity"
    }

    nonisolated private static func normalizeWindowMatchText(_ text: String?) -> String {
        guard let text else { return "" }
        return text
            .lowercased()
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }

    nonisolated private static func sanitizeSearchQuery(_ text: String?) -> String {
        guard let text else { return "" }
        let collapsed = text
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        if collapsed.count <= 80 {
            return collapsed
        }
        return String(collapsed.prefix(80))
    }

    nonisolated private static func windowTitleMatchesTarget(_ normWin: String, usableTitle: String) -> Bool {
        guard !normWin.isEmpty, !usableTitle.isEmpty else { return false }
        if normWin.contains(usableTitle) {
            return true
        }
        if usableTitle.count > 10 {
            let prefix10 = String(usableTitle.prefix(10))
            if normWin.contains(prefix10) {
                return true
            }
        }
        // Handle narrow/truncated window titles like "bpsp清洁..." or "project display visibilit..."
        var head = normWin
        if let dashRange = head.range(of: " - ") {
            head = String(head[..<dashRange.lowerBound])
        }
        while head.hasSuffix(".") || head.hasSuffix("…") {
            head.removeLast()
        }
        head = head.trimmingCharacters(in: .whitespacesAndNewlines)
        if head.count >= 4 && usableTitle.hasPrefix(head) {
            return true
        }
        return false
    }

    nonisolated private static func axAttr(_ element: AXUIElement, _ attr: String) -> AnyObject? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, attr as CFString, &value) == .success ? value : nil
    }

    nonisolated private static func axString(_ element: AXUIElement, _ attr: String) -> String {
        (axAttr(element, attr) as? String) ?? ""
    }

    nonisolated private static func axBool(_ element: AXUIElement, _ attr: String) -> Bool? {
        if let num = axAttr(element, attr) as? NSNumber {
            return num.boolValue
        }
        return nil
    }

    nonisolated private static func axChildren(_ element: AXUIElement) -> [AXUIElement] {
        (axAttr(element, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []
    }

    nonisolated private static func axActions(_ element: AXUIElement) -> [String] {
        var names: CFArray?
        guard AXUIElementCopyActionNames(element, &names) == .success,
              let list = names as? [String] else {
            return []
        }
        return list
    }

    nonisolated private static func axUrlString(_ element: AXUIElement) -> String {
        guard let raw = axAttr(element, kAXURLAttribute as String) else { return "" }
        if let u = raw as? URL { return u.absoluteString }
        if let u = raw as? NSURL { return u.absoluteString ?? "" }
        if let s = raw as? String { return s }
        return ""
    }

    nonisolated private static func extractConversationIdFromUrl(_ rawUrl: String) -> String? {
        guard !rawUrl.isEmpty, let markerRange = rawUrl.range(of: "/c/") else {
            return nil
        }
        let tail = rawUrl[markerRange.upperBound...]
        let endIdx = tail.firstIndex(where: { $0 == "?" || $0 == "#" || $0 == "/" }) ?? tail.endIndex
        let rawId = String(tail[..<endIdx]).trimmingCharacters(in: .whitespacesAndNewlines)
        let decoded = (rawId.removingPercentEncoding ?? rawId).lowercased()
        return decoded.count >= 4 ? decoded : nil
    }

    nonisolated private static func urlMatchesConversationId(_ rawUrl: String, targetId: String) -> Bool {
        guard !targetId.isEmpty, let extracted = extractConversationIdFromUrl(rawUrl) else {
            return false
        }
        return extracted == targetId.lowercased()
    }

    nonisolated private static func isHostWebAreaUrl(_ url: String) -> Bool {
        let lower = url.lowercased()
        return lower.hasPrefix("http://127.0.0.1:") ||
            lower.hasPrefix("http://localhost:") ||
            lower.hasPrefix("https://") ||
            lower.hasPrefix("plugin:")
    }

    nonisolated private static func collectAntigravityWindows(appEl: AXUIElement) -> [AXUIElement] {
        var result: [AXUIElement] = []
        if let wins = axAttr(appEl, kAXWindowsAttribute as String) as? [AXUIElement] {
            result.append(contentsOf: wins)
        }
        for fallbackAttr in [kAXMainWindowAttribute as String, kAXFocusedWindowAttribute as String] {
            if let candRaw = axAttr(appEl, fallbackAttr) {
                let cand = candRaw as! AXUIElement
                if !result.contains(where: { CFEqual($0, cand) }) {
                    result.append(cand)
                }
            }
        }
        return result
    }

    // BFS shallowest-first so nested Sidecar / MCP / Browser iframes never shadow the top-level Antigravity host AXWebArea.
    nonisolated private static func findPrimaryWebArea(_ win: AXUIElement) -> (element: AXUIElement, url: String, title: String)? {
        var queue: [(AXUIElement, Int)] = [(win, 0)]
        var idx = 0
        var visited = 0
        while idx < queue.count && visited < 400 {
            let (cur, depth) = queue[idx]
            idx += 1
            visited += 1
            let role = axString(cur, kAXRoleAttribute as String)
            if role == "AXWebArea" {
                let url = axUrlString(cur)
                if isHostWebAreaUrl(url) {
                    let title = axString(cur, kAXTitleAttribute as String)
                    return (cur, url, title)
                }
                continue
            }
            if depth < 18 {
                for child in axChildren(cur) {
                    queue.append((child, depth + 1))
                }
            }
        }
        return nil
    }

    nonisolated private static func findSidebarGroup(in root: AXUIElement) -> AXUIElement? {
        var visited = 0
        func rec(_ el: AXUIElement, depth: Int) -> AXUIElement? {
            if depth > 30 || visited > 2500 { return nil }
            visited += 1
            let role = axString(el, kAXRoleAttribute as String)
            if role == "AXGroup" && axString(el, kAXDescriptionAttribute as String) == "Sidebar" {
                return el
            }
            for child in axChildren(el) {
                if let found = rec(child, depth: depth + 1) {
                    return found
                }
            }
            return nil
        }
        return rec(root, depth: 0)
    }

    nonisolated private static func findConversationLink(in root: AXUIElement, targetConvId: String) -> AXUIElement? {
        guard !targetConvId.isEmpty else { return nil }
        var visited = 0
        func rec(_ el: AXUIElement, depth: Int) -> AXUIElement? {
            if depth > 42 || visited > 5000 { return nil }
            visited += 1
            let role = axString(el, kAXRoleAttribute as String)
            if role == "AXLink" {
                let url = axUrlString(el)
                if urlMatchesConversationId(url, targetId: targetConvId) {
                    return el
                }
                return nil
            }
            for child in axChildren(el) {
                if let found = rec(child, depth: depth + 1) {
                    return found
                }
            }
            return nil
        }
        if let sidebar = findSidebarGroup(in: root), let hit = rec(sidebar, depth: 0) {
            return hit
        }
        visited = 0
        return rec(root, depth: 0)
    }

    nonisolated private static func findButton(
        in root: AXUIElement,
        maxDepth: Int = 36,
        predicate: (AXUIElement, String, String) -> Bool
    ) -> AXUIElement? {
        var visited = 0
        func rec(_ el: AXUIElement, depth: Int) -> AXUIElement? {
            if depth > maxDepth || visited > 4500 { return nil }
            visited += 1
            if axString(el, kAXRoleAttribute as String) == "AXButton" {
                let title = axString(el, kAXTitleAttribute as String)
                let desc = axString(el, kAXDescriptionAttribute as String)
                if predicate(el, title, desc) {
                    return el
                }
            }
            for child in axChildren(el) {
                if let found = rec(child, depth: depth + 1) {
                    return found
                }
            }
            return nil
        }
        return rec(root, depth: 0)
    }

    nonisolated private static func findConversationSearchInput(in win: AXUIElement) -> AXUIElement? {
        var visited = 0
        func rec(_ el: AXUIElement, depth: Int) -> AXUIElement? {
            if depth > 38 || visited > 4500 { return nil }
            visited += 1
            let role = axString(el, kAXRoleAttribute as String)
            if role == "AXComboBox" || role == "AXTextField" || role == "AXSearchField" {
                let ph = axString(el, kAXPlaceholderValueAttribute as String).lowercased()
                let desc = axString(el, kAXDescriptionAttribute as String).lowercased()
                if ph.contains("search") || ph.contains("conversation") || desc.contains("search conversation") {
                    return el
                }
            }
            for child in axChildren(el) {
                if let found = rec(child, depth: depth + 1) {
                    return found
                }
            }
            return nil
        }
        return rec(win, depth: 0)
    }

    nonisolated private static func subtreeHasUnarchiveButton(_ root: AXUIElement) -> Bool {
        func rec(_ el: AXUIElement, depth: Int) -> Bool {
            if depth > 6 { return false }
            if axString(el, kAXRoleAttribute as String) == "AXButton" {
                let d = axString(el, kAXDescriptionAttribute as String).lowercased()
                let t = axString(el, kAXTitleAttribute as String).lowercased()
                if d == "unarchive" || t == "unarchive" {
                    return true
                }
            }
            for child in axChildren(el) {
                if rec(child, depth: depth + 1) { return true }
            }
            return false
        }
        return rec(root, depth: 0)
    }

    nonisolated private static func collectSearchDialogRows(from searchInput: AXUIElement) -> [AXUIElement] {
        var dialogRoot: AXUIElement = searchInput
        var cur: AXUIElement = searchInput
        for _ in 0..<5 {
            guard let parentRaw = axAttr(cur, kAXParentAttribute as String) else { break }
            let parent = parentRaw as! AXUIElement
            cur = parent
            dialogRoot = parent
            if axString(parent, kAXSubroleAttribute as String) == "AXApplicationDialog" {
                break
            }
        }

        // Locate AXList inside AXApplicationDialog
        func findList(_ el: AXUIElement, depth: Int) -> AXUIElement? {
            if depth > 8 { return nil }
            if axString(el, kAXRoleAttribute as String) == "AXList" {
                return el
            }
            for child in axChildren(el) {
                if let hit = findList(child, depth: depth + 1) {
                    return hit
                }
            }
            return nil
        }

        guard let listEl = findList(dialogRoot, depth: 0) else { return [] }
        var rows: [AXUIElement] = []
        for groupOrRow in axChildren(listEl) {
            let role = axString(groupOrRow, kAXRoleAttribute as String)
            if role == "AXGroup" && !axActions(groupOrRow).contains(kAXPressAction as String) {
                for row in axChildren(groupOrRow) where axActions(row).contains(kAXPressAction as String) {
                    rows.append(row)
                }
            } else if axActions(groupOrRow).contains(kAXPressAction as String) {
                rows.append(groupOrRow)
            }
        }
        return rows
    }

    nonisolated private static func postKeyToPid(_ pid: pid_t, keyCode: CGKeyCode, flags: CGEventFlags = []) {
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) else {
            return
        }
        down.flags = flags
        up.flags = flags
        down.postToPid(pid)
        usleep(22_000)
        up.postToPid(pid)
    }

    nonisolated private static func raiseAndFocusWindow(_ win: AXUIElement, appEl: AXUIElement) {
        _ = AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        _ = AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementPerformAction(win, kAXRaiseAction as CFString)
        _ = AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    }

    private func notifyPetFocusFeedback(
        matched: Bool,
        reason: String,
        conversationId: String?,
        title: String?,
        workspaceName: String?,
        completionKey: String? = nil
    ) {
        guard isPetLoaded else { return }
        let payload: [String: Any] = [
            "matched": matched,
            "reason": reason,
            "conversationId": conversationId ?? "",
            "title": title ?? "",
            "workspaceName": workspaceName ?? "",
            "completionKey": completionKey ?? "",
        ]
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: jsonData, encoding: .utf8) else {
            return
        }
        let script = "window.__gemipulseFocusFeedback?.(\(jsonStr))"
        DispatchQueue.main.async { [weak self] in
            self?.petWebView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func navigateConversationViaAX(
        targetPid: pid_t,
        generation: UInt64,
        targetConvId: String,
        searchQuery: String,
        usableTitle: String,
        usableWorkspace: String,
        conversationId: String?,
        title: String?,
        workspaceName: String?,
        completionKey: String?
    ) {
        focusNavigationQueue.async { [weak self] in
            guard let self else { return }

            func isGenerationValid() -> Bool {
                var valid = false
                DispatchQueue.main.sync {
                    valid = !self.isTerminating && self.focusNavigationGeneration == generation
                }
                return valid
            }

            func emitFeedback(matched: Bool, reason: String) {
                DispatchQueue.main.async { [weak self] in
                    guard let self, !self.isTerminating, self.focusNavigationGeneration == generation else { return }
                    self.notifyPetFocusFeedback(
                        matched: matched,
                        reason: reason,
                        conversationId: conversationId,
                        title: title,
                        workspaceName: workspaceName,
                        completionKey: completionKey
                    )
                }
            }

            guard AXIsProcessTrusted() else {
                emitFeedback(matched: false, reason: "no_ax_permission")
                return
            }

            let appEl = AXUIElementCreateApplication(targetPid)
            AXUIElementSetMessagingTimeout(appEl, 1.2)
            // Unlock Electron/Chromium DOM accessibility tree (AXWebArea + Sidebar AXLink URLs + Search modal).
            let manualErr = AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
            if manualErr == .apiDisabled {
                emitFeedback(matched: false, reason: "no_ax_permission")
                return
            }
            _ = AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)

            // Wait up to ~920ms across cross-Space switch or fresh cold-reboot Chromium AX tree initialization.
            var windows: [AXUIElement] = []
            var webInfos: [(win: AXUIElement, normWinTitle: String, webArea: AXUIElement, webUrl: String)] = []
            for _ in 0..<23 {
                if !isGenerationValid() { return }
                _ = AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
                windows = Self.collectAntigravityWindows(appEl: appEl)
                webInfos.removeAll(keepingCapacity: true)
                for win in windows {
                    let normWin = Self.normalizeWindowMatchText(Self.axString(win, kAXTitleAttribute as String))
                    if let wa = Self.findPrimaryWebArea(win) {
                        webInfos.append((win, normWin, wa.element, wa.url))
                    }
                }
                if !webInfos.isEmpty {
                    break
                }
                usleep(40_000)
            }

            guard !windows.isEmpty else {
                emitFeedback(matched: false, reason: "sidebar_or_no_window")
                return
            }

            // Tier 1: Check if exact conversationId (or title when conversationId is absent) is ALREADY active in an open window.
            // Never short-circuit on title alone when targetConvId is known (prevents duplicate-title false positives).
            if !targetConvId.isEmpty {
                if let exactHit = webInfos.first(where: { Self.urlMatchesConversationId($0.webUrl, targetId: targetConvId) }) {
                    Self.raiseAndFocusWindow(exactHit.win, appEl: appEl)
                    emitFeedback(matched: true, reason: "already_active")
                    return
                }
            } else if !usableTitle.isEmpty {
                if let titleHit = webInfos.first(where: { Self.windowTitleMatchesTarget($0.normWinTitle, usableTitle: usableTitle) }) {
                    Self.raiseAndFocusWindow(titleHit.win, appEl: appEl)
                    emitFeedback(matched: true, reason: "title")
                    return
                }
                for win in windows {
                    let normWin = Self.normalizeWindowMatchText(Self.axString(win, kAXTitleAttribute as String))
                    if Self.windowTitleMatchesTarget(normWin, usableTitle: usableTitle) {
                        Self.raiseAndFocusWindow(win, appEl: appEl)
                        emitFeedback(matched: true, reason: "title")
                        return
                    }
                }
            }

            // Choose best target window (prefer matching workspace in multi-window setups).
            let targetWin: AXUIElement = {
                if !usableWorkspace.isEmpty {
                    if let wsHit = webInfos.first(where: { $0.normWinTitle.contains(usableWorkspace) }) {
                        return wsHit.win
                    }
                    if let wsWin = windows.first(where: {
                        Self.normalizeWindowMatchText(Self.axString($0, kAXTitleAttribute as String)).contains(usableWorkspace)
                    }) {
                        return wsWin
                    }
                }
                return webInfos.first?.win ?? windows[0]
            }()
            Self.raiseAndFocusWindow(targetWin, appEl: appEl)

            let beforeUrl = Self.findPrimaryWebArea(targetWin)?.url ?? ""
            let beforeWinTitle = Self.normalizeWindowMatchText(Self.axString(targetWin, kAXTitleAttribute as String))

            // Tier 2: Direct Left-Sidebar AXLink (/c/<conversationId>) AXPress.
            // Zero keyboard events, zero clipboard usage, zero right-hand Aux Pane expansion, exact UUID accuracy.
            if !targetConvId.isEmpty {
                var didExpandSidebar = false
                var expandedProjectTitle: String?

                let restoreSidebarState = {
                    if let projTitle = expandedProjectTitle {
                        let scope = Self.findSidebarGroup(in: targetWin) ?? targetWin
                        if let projBtn = Self.findButton(in: scope, maxDepth: 36, predicate: { el, t, _ in
                            t == projTitle && Self.axBool(el, kAXExpandedAttribute as String) == true
                        }) {
                            _ = AXUIElementPerformAction(projBtn, kAXPressAction as CFString)
                        }
                        expandedProjectTitle = nil
                    }
                    if didExpandSidebar {
                        if let sbBtn = Self.findButton(in: targetWin, maxDepth: 36, predicate: { el, _, d in
                            d == "Toggle Sidebar" && Self.axBool(el, kAXExpandedAttribute as String) == true
                        }) {
                            _ = AXUIElementPerformAction(sbBtn, kAXPressAction as CFString)
                        }
                        didExpandSidebar = false
                    }
                }

                var matchedLink = Self.findConversationLink(in: targetWin, targetConvId: targetConvId)

                if matchedLink == nil {
                    // 2a. If Left Sidebar is collapsed, temporarily open it.
                    if let toggleBtn = Self.findButton(in: targetWin, maxDepth: 36, predicate: { _, _, d in d == "Toggle Sidebar" }),
                       Self.axBool(toggleBtn, kAXExpandedAttribute as String) == false {
                        _ = AXUIElementPerformAction(toggleBtn, kAXPressAction as CFString)
                        didExpandSidebar = true
                        usleep(95_000)
                        matchedLink = Self.findConversationLink(in: targetWin, targetConvId: targetConvId)
                    }
                }

                if matchedLink == nil && !usableWorkspace.isEmpty {
                    // 2b. If target conversation's Project group is collapsed in Sidebar, temporarily expand it.
                    let reservedTitles: Set<String> = ["pinned", "projects", "automations", "settings"]
                    let sidebarScope = Self.findSidebarGroup(in: targetWin) ?? targetWin
                    let collapsedProjBtn = Self.findButton(in: sidebarScope, maxDepth: 36) { el, t, _ in
                        let normT = Self.normalizeWindowMatchText(t)
                        guard !normT.isEmpty, !reservedTitles.contains(normT) else { return false }
                        guard Self.axBool(el, kAXExpandedAttribute as String) == false else { return false }
                        return normT == usableWorkspace || normT.contains(usableWorkspace) || usableWorkspace.contains(normT)
                    }
                    if let projBtn = collapsedProjBtn {
                        let rawProjTitle = Self.axString(projBtn, kAXTitleAttribute as String)
                        if AXUIElementPerformAction(projBtn, kAXPressAction as CFString) == .success {
                            expandedProjectTitle = rawProjTitle
                            usleep(95_000)
                            matchedLink = Self.findConversationLink(in: targetWin, targetConvId: targetConvId)
                        }
                    }
                }

                if let link = matchedLink {
                    let pressErr = AXUIElementPerformAction(link, kAXPressAction as CFString)
                    usleep(55_000)
                    restoreSidebarState()
                    if pressErr == .success {
                        for _ in 0..<14 {
                            if !isGenerationValid() { return }
                            if let wa = Self.findPrimaryWebArea(targetWin),
                               Self.urlMatchesConversationId(wa.url, targetId: targetConvId) {
                                Self.raiseAndFocusWindow(targetWin, appEl: appEl)
                                emitFeedback(matched: true, reason: "ax_sidebar_link")
                                return
                            }
                            usleep(40_000)
                        }
                    }
                } else {
                    restoreSidebarState()
                }
            }

            // Tier 3: Pure-AX Search Conversations Modal (for deeper history items not rendered in Sidebar).
            // Opens via Search Conversations AXButton, sets query via kAXValueAttribute (zero clipboard),
            // scores non-archived rows by title + workspace, and presses row directly via AXPress.
            if !searchQuery.isEmpty {
                let closeSearchModalIfOpen = {
                    if Self.findConversationSearchInput(in: targetWin) != nil {
                        Self.postKeyToPid(targetPid, keyCode: 0x35) // Escape targeted strictly to Antigravity PID
                        usleep(60_000)
                    }
                }

                // If Search Conversations modal is not already open, press the Search Conversations button.
                if Self.findConversationSearchInput(in: targetWin) == nil {
                    if let searchBtn = Self.findButton(in: targetWin, maxDepth: 36, predicate: { _, _, d in d == "Search Conversations" }) {
                        _ = AXUIElementPerformAction(searchBtn, kAXPressAction as CFString)
                    }
                }

                var searchInput: AXUIElement?
                for _ in 0..<10 {
                    if !isGenerationValid() {
                        closeSearchModalIfOpen()
                        return
                    }
                    if let tf = Self.findConversationSearchInput(in: targetWin) {
                        searchInput = tf
                        break
                    }
                    usleep(35_000)
                }

                if let tf = searchInput {
                    _ = AXUIElementSetAttributeValue(tf, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                    _ = AXUIElementSetAttributeValue(tf, kAXValueAttribute as CFString, searchQuery as CFTypeRef)
                    usleep(320_000)

                    if !isGenerationValid() {
                        closeSearchModalIfOpen()
                        return
                    }

                    if let liveTf = Self.findConversationSearchInput(in: targetWin) {
                        let rows = Self.collectSearchDialogRows(from: liveTf)
                        var bestRow: AXUIElement?
                        var bestRowIdx = 0
                        var bestScore = Int.min

                        for (idx, row) in rows.prefix(15).enumerated() {
                            let rowText = Self.normalizeWindowMatchText(
                                Self.axString(row, kAXValueAttribute as String) + " " +
                                Self.axString(row, kAXTitleAttribute as String) + " " +
                                Self.axString(row, kAXDescriptionAttribute as String)
                            )
                            guard !rowText.isEmpty else { continue }
                            var score = 0
                            if !usableTitle.isEmpty {
                                if rowText.hasPrefix(usableTitle) {
                                    score += 140
                                } else if rowText.contains(usableTitle) {
                                    score += 80
                                } else if usableTitle.count > 10 && rowText.contains(String(usableTitle.prefix(10))) {
                                    score += 55
                                } else {
                                    continue
                                }
                            }
                            if !usableWorkspace.isEmpty && rowText.contains(usableWorkspace) {
                                score += 55
                            }
                            if !Self.subtreeHasUnarchiveButton(row) {
                                score += 220
                            }
                            score -= idx * 2
                            if score > bestScore {
                                bestScore = score
                                bestRow = row
                                bestRowIdx = idx
                            }
                        }

                        if let chosenRow = bestRow {
                            _ = AXUIElementPerformAction(chosenRow, kAXPressAction as CFString)
                            var verifiedReason: String?

                            for attempt in 0..<13 {
                                usleep(42_000)
                                if !isGenerationValid() { return }
                                let nowUrl = Self.findPrimaryWebArea(targetWin)?.url ?? ""
                                let nowWinTitle = Self.normalizeWindowMatchText(Self.axString(targetWin, kAXTitleAttribute as String))
                                if !targetConvId.isEmpty && Self.urlMatchesConversationId(nowUrl, targetId: targetConvId) {
                                    verifiedReason = "ax_search_exact"
                                    break
                                }
                                if targetConvId.isEmpty && !usableTitle.isEmpty && Self.windowTitleMatchesTarget(nowWinTitle, usableTitle: usableTitle) {
                                    verifiedReason = "ax_search_title"
                                    break
                                }
                                if !nowUrl.isEmpty && nowUrl != beforeUrl && Self.findConversationSearchInput(in: targetWin) == nil {
                                    verifiedReason = "ax_search_switched"
                                    break
                                }
                                if !nowWinTitle.isEmpty && nowWinTitle != beforeWinTitle && Self.findConversationSearchInput(in: targetWin) == nil {
                                    verifiedReason = "ax_search_switched"
                                    break
                                }
                                // Backup at ~170ms: if AXStaticText wrapper didn't trigger React click and top row is bestRowIdx==0, send Return directly to targetPid.
                                if attempt == 3 && bestRowIdx == 0 && Self.findConversationSearchInput(in: targetWin) != nil {
                                    Self.postKeyToPid(targetPid, keyCode: 0x24)
                                }
                            }

                            closeSearchModalIfOpen()
                            if let reason = verifiedReason {
                                Self.raiseAndFocusWindow(targetWin, appEl: appEl)
                                emitFeedback(matched: true, reason: reason)
                                return
                            }
                        } else {
                            closeSearchModalIfOpen()
                        }
                    } else {
                        closeSearchModalIfOpen()
                    }
                }
            }

            if !usableWorkspace.isEmpty && beforeWinTitle.contains(usableWorkspace) && !usableTitle.isEmpty {
                emitFeedback(matched: false, reason: "workspace_only")
            } else {
                emitFeedback(matched: false, reason: "sidebar_or_no_window")
            }
        }
    }

    private func activateAntigravityHostApp(
        conversationId: String? = nil,
        title: String? = nil,
        workspaceName: String? = nil,
        sidecarDelivered: Bool = false,
        completionKey: String? = nil
    ) {
        // Cancel any previous in-flight focus navigation on a newer click
        focusNavigationGeneration &+= 1
        let currentGen = focusNavigationGeneration

        // Relinquish nonactivatingPanel key window focus immediately so our panel never captures host focus
        petPanel?.isPopoverExpanded = false
        if petPanel?.isKeyWindow == true {
            petPanel?.resignKey()
        }
        if modalWindow?.isKeyWindow == true {
            modalWindow?.resignKey()
        }
        NSApp.deactivate()

        // P1-4: Exact bundle ID match (avoid background helpers like antigravity-hud-guard)
        let runningTarget = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.antigravity").first
            ?? NSWorkspace.shared.runningApplications.first {
                $0.activationPolicy == .regular && $0.localizedName == "Antigravity"
            }
        guard let target = runningTarget else {
            let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.google.antigravity")
                ?? URL(fileURLWithPath: "/Applications/Antigravity.app")
            if FileManager.default.fileExists(atPath: appURL.path) {
                let cfg = NSWorkspace.OpenConfiguration()
                cfg.activates = true
                cfg.createsNewApplicationInstance = false
                NSWorkspace.shared.openApplication(at: appURL, configuration: cfg, completionHandler: nil)
                if title != nil || workspaceName != nil || conversationId != nil {
                    notifyPetFocusFeedback(
                        matched: false,
                        reason: "not_running",
                        conversationId: conversationId,
                        title: title,
                        workspaceName: workspaceName,
                        completionKey: completionKey
                    )
                }
            }
            return
        }

        if target.isHidden {
            target.unhide()
        }
        let activated = target.activate(options: [])
        let alreadyFront = NSWorkspace.shared.frontmostApplication?.processIdentifier == target.processIdentifier
        if (!activated || !alreadyFront), let appURL = target.bundleURL {
            let cfg = NSWorkspace.OpenConfiguration()
            cfg.activates = true
            cfg.createsNewApplicationInstance = false
            NSWorkspace.shared.openApplication(at: appURL, configuration: cfg, completionHandler: nil)
        }

        if sidecarDelivered {
            notifyPetFocusFeedback(
                matched: true,
                reason: "sidecar",
                conversationId: conversationId,
                title: title,
                workspaceName: workspaceName,
                completionKey: completionKey
            )
            return
        }

        let targetConvId = (conversationId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let normTitle = Self.normalizeWindowMatchText(title)
        let usableTitle = (normTitle.isEmpty || normTitle == "antigravity") ? "" : normTitle
        let searchQuery = Self.sanitizeSearchQuery(title)
        let normWorkspace = Self.normalizeWindowMatchText(workspaceName)
        let usableWorkspace = (normWorkspace.isEmpty || normWorkspace == "default" || normWorkspace == "default-workspace" || normWorkspace == "antigravity")
            ? ""
            : normWorkspace

        let wantsConversationTarget = !targetConvId.isEmpty || !usableTitle.isEmpty || !usableWorkspace.isEmpty
        guard wantsConversationTarget else {
            if AXIsProcessTrusted() {
                let appEl = AXUIElementCreateApplication(target.processIdentifier)
                AXUIElementSetMessagingTimeout(appEl, 0.5)
                if let firstWin = Self.collectAntigravityWindows(appEl: appEl).first {
                    Self.raiseAndFocusWindow(firstWin, appEl: appEl)
                } else {
                    _ = AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
                }
            }
            return
        }

        navigateConversationViaAX(
            targetPid: target.processIdentifier,
            generation: currentGen,
            targetConvId: targetConvId,
            searchQuery: searchQuery,
            usableTitle: usableTitle,
            usableWorkspace: usableWorkspace,
            conversationId: conversationId,
            title: title,
            workspaceName: workspaceName,
            completionKey: completionKey
        )
    }

    private func handleBackgroundAlertNotification(reason: String, allowChime: Bool) {
        guard !isTerminating, !isScreenSleeping else { return }
        let hostBackground = !isAntigravityFrontmost()
        guard hostBackground else { return }

        if reason == "hitl" {
            if edgePeekSide != nil {
                isCuriousPeek = true
                if let panel = petPanel, let side = edgePeekSide {
                    let screen = preferredScreen(forPoint: NSPoint(x: panel.frame.midX, y: panel.frame.midY)) ?? NSScreen.main
                    if let screen {
                        let target = peekTargetOrigin(for: side, size: panel.frame.size, on: screen)
                        animatePanelOrigin(to: target, duration: 0.28, overshoot: 0.04, completion: nil)
                    }
                }
            }
            return
        }

        if reason == "done_success" || reason == "error_halted" {
            if edgePeekSide != nil {
                exitEdgePeek(animated: true)
                backgroundCelebrateRevertTimer?.invalidate()
                let timer = Timer(timeInterval: 4.8, repeats: false) { [weak self] _ in
                    Task { @MainActor [weak self] in
                        self?.backgroundCelebrateRevertTimer = nil
                        self?.scheduleEdgePeekIdleTimer()
                    }
                }
                backgroundCelebrateRevertTimer = timer
                RunLoop.main.add(timer, forMode: .common)
            }
            if allowChime && completionChimeEnabled {
                let soundName = reason == "error_halted" ? NSSound.Name("Basso") : NSSound.Name("Glass")
                if let sound = NSSound(named: soundName) {
                    sound.volume = 0.45
                    sound.play()
                }
            }
        }
    }

    private static func sniffImageExtension(_ data: Data) -> String {
        guard data.count >= 4 else { return "png" }
        let b = [UInt8](data.prefix(4))
        if b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47 { return "png" }
        if b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF { return "jpg" }
        if (b[0] == 0x49 && b[1] == 0x49 && b[2] == 0x2A && b[3] == 0x00) ||
           (b[0] == 0x4D && b[1] == 0x4D && b[2] == 0x00 && b[3] == 0x2A) { return "tiff" }
        return "png"
    }

    private func handlePetDropzonePayload(files: [String], text: String?, imageData: Data?) -> Bool {
        guard let baseURL = serverBaseURL else { return false }
        var bodyObj: [String: Any] = [:]
        if !files.isEmpty {
            bodyObj["files"] = files
        } else if let imageData, !imageData.isEmpty {
            // P2-6: Stage raw dragged image (e.g. >12MB Retina TIFF) to local dropzone file instead of giant base64 JSON
            let dropDir = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(".gemini/config/gemipulse/dropzone", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: dropDir, withIntermediateDirectories: true)
                let ext = Self.sniffImageExtension(imageData)
                let stagedURL = dropDir.appendingPathComponent("staged-\(Int(Date().timeIntervalSince1970 * 1000)).\(ext)")
                try imageData.write(to: stagedURL, options: .atomic)
                bodyObj["files"] = [stagedURL.path]
            } catch {
                bodyObj["imageBase64"] = imageData.base64EncodedString()
                bodyObj["imageName"] = "dropped-image"
            }
        } else if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            bodyObj["text"] = text
        } else {
            return false
        }

        guard let bodyData = try? JSONSerialization.data(withJSONObject: bodyObj) else { return false }
        let url = baseURL.appendingPathComponent("api/dropzone/ingest")
        // P1-5: Dedicated 90s timeout for multi-image sips/ffmpeg dropzone processing (not 5s default!)
        var req = authorizedRequest(url: url, method: "POST", body: bodyData)
        req.timeoutInterval = 90.0
        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard error == nil,
                  let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  (json["ok"] as? Bool) == true else {
                Task { @MainActor [weak self] in
                    self?.notifyPetAutoSyncToast("投喂处理失败，请检查文件格式", isError: true)
                }
                return
            }
            let clipboardText = (json["clipboardText"] as? String) ?? ""
            let summary = (json["summary"] as? String) ?? "已完成投喂整理 · 已复制"
            let kind = (json["kind"] as? String) ?? "files"
            Task { @MainActor [weak self] in
                guard let self else { return }
                if !clipboardText.isEmpty {
                    let pb = NSPasteboard.general
                    pb.clearContents()
                    pb.setString(clipboardText, forType: .string)
                    self.lastPasteboardChangeCount = pb.changeCount
                }
                // P2-10: Return explicit boolean `true` so async evaluateJavaScript never receives undefined
                if self.isPetLoaded,
                   let argsData = try? JSONSerialization.data(withJSONObject: [summary, kind]),
                   let argsJSON = String(data: argsData, encoding: .utf8) {
                    let script = "(function(){ const a = \(argsJSON); window.__agyOnDropIngested?.(a[0], a[1]); return true; })()"
                    _ = try? await self.petWebView.evaluateJavaScript(script)
                }
            }
        }.resume()
        return true
    }

    private func fetchPetSettingsFromServer() {
        guard let baseURL = serverBaseURL else { return }
        let url = urlWithToken(baseURL.appendingPathComponent("api/pet-settings"))
        let request = authorizedRequest(url: url, method: "GET")
        URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
            guard let data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let settings = obj["settings"] as? [String: Any] else {
                return
            }
            Task { @MainActor in
                self?.applyNativePetSettings(settings)
            }
        }.resume()
    }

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
            scheduleEdgePeekIdleTimer()
            resumeRoamIfEligible(afterDelay: 1.2)
        }
    }

    private func openModal(view: String, model: String?, subview: String? = nil) {
        collapsePetPopoverAtomically()
        modalWindow.level = elevatedModalLevel()
        if !modalWindow.isVisible {
            modalWindow.setFrame(centeredModalFrame(), display: true)
        }
        modalWindow.makeKeyAndOrderFront(nil)
        modalWindow.makeFirstResponder(modalWebView)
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
        cursorWasInsideModal = false
        modalWindow.orderOut(nil)
    }

    @objc private func handleOpenOverview() {
        openModal(view: "overview", model: nil, subview: "insights")
    }

    @objc private func handleTogglePopover() {
        if edgePeekSide != nil || isApproachingEdgePeek {
            exitEdgePeek(animated: false)
        }
        if !petPanel.isVisible {
            petPanel.orderFrontRegardless()
            isPetPanelOccluded = false
            syncActivitySuspensionState()
        }
        if isPetLoaded {
            petWebView.evaluateJavaScript("window.__agyPetTogglePopover?.()", completionHandler: nil)
        }
    }

    @objc private func handleFeedTreat() {
        collapsePetPopoverAtomically()
        if edgePeekSide != nil || isApproachingEdgePeek {
            exitEdgePeek(animated: true)
        }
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
        setRoamEnabled(next, exitEdgePeekIfActive: next)
        postPetSettingsUpdate(["roamEnabled": next])
    }

    @objc private func handleSelectRoamScope(_ sender: NSMenuItem) {
        guard let scope = sender.representedObject as? String,
              ["fullscreen", "bottom", "notch"].contains(scope) else {
            return
        }
        setRoamScope(scope)
        postPetSettingsUpdate(["roamScope": scope])
    }

    @objc private func handleToggleCompletionChime() {
        let next = !completionChimeEnabled
        completionChimeEnabled = next
        refreshTrayMenu()
        postPetSettingsUpdate(["completionChimeEnabled": next])
        notifyPetAutoSyncToast(
            next ? "🔔 已开启后台长任务完成轻星铃" : "🔕 已切回静音探头庆祝",
            isError: false
        )
    }

    @objc private func handleToggleClipboardGuard() {
        let next = !clipboardGuardEnabled
        clipboardGuardEnabled = next
        if next {
            lastPasteboardChangeCount = NSPasteboard.general.changeCount
        }
        refreshTrayMenu()
        postPetSettingsUpdate(["clipboardGuardEnabled": next])
        notifyPetAutoSyncToast(
            next ? "🛡️ 已开启剪贴板敏感密钥脱敏守卫" : "已关闭剪贴板密钥脱敏守卫",
            isError: false
        )
    }

    @objc private func handleToggleGhostMode() {
        let next = !ghostModeEnabled
        setGhostMode(next)
        postPetSettingsUpdate(["ghostModeEnabled": next])
    }

    @objc private func handleSelectFocusTimer(_ sender: NSMenuItem) {
        let mins = (sender.representedObject as? NSNumber)?.intValue ?? 0
        if mins > 0 {
            let endMs = Date().timeIntervalSince1970 * 1000.0 + Double(mins) * 60_000.0
            focusMinutes = mins
            focusEndAtMs = endMs
            postPetSettingsUpdate(["focusMinutes": mins, "focusEndAtMs": endMs])
            notifyPetAutoSyncToast("🍅 已开启 \(mins) 分钟心流专注计时", isError: false)
        } else {
            focusMinutes = 0
            focusEndAtMs = 0
            postPetSettingsUpdate(["focusMinutes": 0, "focusEndAtMs": 0])
            notifyPetAutoSyncToast("已取消当前心流专注计时", isError: false)
        }
        refreshTrayMenu()
    }

    @objc private func handleTogglePrivacyBlur() {
        let next = !privacyBlur
        privacyBlur = next
        refreshTrayMenu()
        postPetSettingsUpdate(["privacyBlur": next])
        if isPetLoaded {
            petWebView.evaluateJavaScript("window.__agySetPrivacyBlur?.(\(next ? "true" : "false"))", completionHandler: nil)
        }
    }

    @objc private func handleSelectOpacity(_ sender: NSMenuItem) {
        guard let raw = (sender.representedObject as? NSNumber)?.doubleValue else { return }
        let next = clampedOpacity(raw)
        setPetOpacity(next, animated: true)
        postPetSettingsUpdate(["opacity": Double(next)])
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
        fetchPetSettingsFromServer()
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
        stopRoamTimers()
        stopThrowPhysics(notifyLanded: false)
        stopEdgePeekTimers()
        if edgePeekSide != nil {
            edgePeekSide = nil
            if isPetLoaded {
                petWebView.evaluateJavaScript("window.__agySetEdgePeekState?.(null, 'instant')", completionHandler: nil)
            }
        }
        petStageShiftX = 0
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
        syncWebViewEdgeLayout(force: true)
        updatePetPanelClickThrough()
        refreshTrayMenu()
    }

    @objc private func handleQuitApp() {
        if isSidecarAttached {
            postPetSettingsAndTerminate(["desktopPetEnabled": false])
            return
        }
        NSApp.terminate(nil)
    }
}
