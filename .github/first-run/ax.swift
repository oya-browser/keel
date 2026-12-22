// Clicks and reads another app's window through macOS accessibility: `ax text`, `ax click <words>`, `ax type <words>`.
import AppKit
let args = CommandLine.arguments
guard let app = NSWorkspace.shared.runningApplications.first(where: { $0.executableURL?.lastPathComponent == "keel-desktop" }) else { print("NOAPP"); exit(2) }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
func get(_ e: AXUIElement, _ k: String) -> AnyObject? { var v: AnyObject?; AXUIElementCopyAttributeValue(e, k as CFString, &v); return v }
func words(_ e: AXUIElement) -> String { ["AXTitle", "AXDescription", "AXValue"].compactMap { get(e, $0) as? String }.filter { !$0.isEmpty }.joined(separator: " ") }
func deep(_ e: AXUIElement) -> String { let own = words(e); if !own.isEmpty { return own }; return ((get(e, "AXChildren") as? [AXUIElement]) ?? []).map(deep).filter { !$0.isEmpty }.joined(separator: " ") }
var all: [AXUIElement] = []
func walk(_ e: AXUIElement, _ d: Int) { if d > 60 || all.count > 6000 { return }; all.append(e); for c in (get(e, "AXChildren") as? [AXUIElement]) ?? [] { walk(c, d + 1) } }
for w in (get(root, "AXWindows") as? [AXUIElement]) ?? [] { walk(w, 0) }
let press: Set<String> = ["AXButton", "AXRadioButton", "AXMenuItem", "AXLink", "AXTab"]
func centre(_ e: AXUIElement) -> CGPoint? {
  guard let p = get(e, "AXPosition"), let s = get(e, "AXSize") else { return nil }
  var o = CGPoint.zero, z = CGSize.zero; AXValueGetValue(p as! AXValue, .cgPoint, &o); AXValueGetValue(s as! AXValue, .cgSize, &z)
  return z.width < 1 ? nil : CGPoint(x: o.x + z.width / 2, y: o.y + z.height / 2)
}
func mouse(_ p: CGPoint) { for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap); usleep(60_000) } }
switch args[1] {
case "text": print(all.map(words).filter { !$0.isEmpty }.joined(separator: "\n"))
case "click":
  app.activate()
  let hits = all.filter { press.contains((get($0, "AXRole") as? String) ?? "") && deep($0).hasPrefix(args[2]) }
  guard let hit = args.contains("--first") ? hits.first : hits.last, let p = centre(hit) else { print("NOTFOUND"); exit(3) }
  mouse(p); print("OK")
case "type":
  app.activate()
  guard let box = all.last(where: { (get($0, "AXRole") as? String) == "AXTextArea" }), let p = centre(box) else { print("NOTFOUND"); exit(3) }
  mouse(p); usleep(300_000)
  for ch in args[2] { var u = Array(String(ch).utf16); for down in [true, false] { let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down); e?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u); e?.post(tap: .cghidEventTap) }; usleep(12_000) }
  for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down)?.post(tap: .cghidEventTap) }
  print("OK")
default: exit(1)
}
