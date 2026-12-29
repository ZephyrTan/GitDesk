import { File, Image } from 'lucide-react'
import { glyphFor } from './workbench'

export function FileGlyph({ path }: { path: string }) {
  const [text, color] = glyphFor(path)
  const Icon = /\.(png|jpg|gif|svg|jpeg|webp)$/i.test(path) ? Image : File
  return (
    <span className={'file-glyph glyph-' + color} aria-hidden="true">
      {text || <Icon size={15} />}
    </span>
  )
}
