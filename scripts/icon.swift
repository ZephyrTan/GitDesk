import AppKit
let url=URL(fileURLWithPath:"src-tauri/icons")
let size=NSSize(width:1024,height:1024)
let target=NSImage(size:size)
target.lockFocus()
let shape=NSBezierPath(roundedRect:NSRect(x:82,y:82,width:860,height:860),xRadius:196,yRadius:196)
NSGradient(starting:NSColor(srgbRed:0.13,green:0.47,blue:1,alpha:1),ending:NSColor(srgbRed:0.05,green:0.15,blue:0.64,alpha:1))!.draw(in:shape,angle:-70)
NSColor.white.set()
let path=NSBezierPath()
path.lineWidth=56
path.move(to:NSPoint(x:353,y:285))
path.line(to:NSPoint(x:353,y:743))
path.move(to:NSPoint(x:353,y:313))
path.curve(to:NSPoint(x:663,y:675),controlPoint1:NSPoint(x:353,y:583),controlPoint2:NSPoint(x:663,y:390))
path.stroke()
for (x,y) in [(353,289),(353,731),(663,701)] {
 let r=NSRect(x:x-90,y:y-90,width:180,height:180)
 NSColor.white.setFill(); NSBezierPath(ovalIn:r).fill()
 NSColor(srgbRed:0.12,green:0.35,blue:0.9,alpha:1).setFill()
 NSBezierPath(ovalIn:r.insetBy(dx:54,dy:54)).fill()
}
let tick=NSBezierPath()
tick.move(to:NSPoint(x:569,y:318));tick.line(to:NSPoint(x:633,y:255));tick.line(to:NSPoint(x:778,y:411))
tick.lineWidth=55;tick.lineJoinStyle = .round; tick.lineCapStyle = .round
NSColor(srgbRed:0.49,green:1,blue:0.82,alpha:1).setStroke()
tick.stroke()
target.unlockFocus()
let rep=NSBitmapImageRep(data:target.tiffRepresentation!)!
try! rep.representation(using:.png,properties:[:])!.write(to:url.appendingPathComponent("icon.png"))
