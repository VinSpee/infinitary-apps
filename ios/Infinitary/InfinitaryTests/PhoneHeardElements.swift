import UIKit
import XCTest

/// What a screen reader reaches in a window: SwiftUI draws its buttons as no views of their own, so a hosted test finds
/// one by what it says and where it stands.
struct PhoneHeardElement {
    let label: String
    let hint: String
    /// On the screen, as a screen reader outlines it.
    let frame: CGRect
}

extension UIView {
    /// Every element a screen reader reaches under this view.
    func heard() -> [PhoneHeardElement] {
        var read: [PhoneHeardElement] = [], met = Set<ObjectIdentifier>(), waiting: [NSObject] = [self]
        while let next = waiting.popLast() {
            guard met.insert(ObjectIdentifier(next)).inserted else { continue }
            if let label = next.accessibilityLabel, next.isAccessibilityElement {
                read.append(PhoneHeardElement(label: label, hint: next.accessibilityHint ?? "", frame: next.accessibilityFrame))
            }
            if let children = next.accessibilityElements { waiting += children.compactMap { $0 as? NSObject } }
            let count = next.accessibilityElementCount()
            if count != NSNotFound, count > 0 {
                waiting += (0..<count).compactMap { next.accessibilityElement(at: $0) as? NSObject }
            }
            if let view = next as? UIView { waiting += view.subviews }
        }
        return read
    }
}

/// The simulator's own switch for an accessibility reader, which only a test's process turns: SwiftUI makes its
/// accessibility elements only while one is there.
struct AccessibilityReader {
    private let set: @convention(c) (Int32) -> Void

    init?() {
        let root = ProcessInfo.processInfo.environment["IPHONE_SIMULATOR_ROOT"] ?? ""
        guard let library = dlopen(root + "/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return nil }
        set = unsafeBitCast(symbol, to: (@convention(c) (Int32) -> Void).self)
    }

    func turn(on: Bool) { set(on ? 1 : 0) }
}
