// swift window-shot.swift <title-substring> <out.png>
// Captures just the VS Code test window (not the whole screen).
import CoreGraphics
import Foundation
let args = CommandLine.arguments
let needle = args[1], out = args[2]
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for w in list {
  let owner = w[kCGWindowOwnerName as String] as? String ?? ""
  let title = w[kCGWindowName as String] as? String ?? ""
  if (owner.contains("Electron") || owner.contains("Code")) && title.contains(needle) {
    let id = w[kCGWindowNumber as String] as! Int
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-x", "-o", "-l\(id)", out]
    try! p.run(); p.waitUntilExit()
    print("captured window \(id): \(title)")
    exit(0)
  }
}
print("window not found"); exit(1)
