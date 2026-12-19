import { useRef, useState } from 'react'
import { PhotoPicker, type PhotoResult } from './PhotoPicker'
import { InstagramEditor } from './InstagramEditor'

export function InstagramSection({ ideaText }: { ideaText: string }) {
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoResult | null>(null)
  const pickerRef = useRef<HTMLDivElement>(null)

  return (
    <div>
      <div ref={pickerRef}>
        <PhotoPicker
          ideaText={ideaText}
          selectedPhoto={selectedPhoto}
          onSelectPhoto={setSelectedPhoto}
        />
      </div>
      <div className="mt-10">
        <InstagramEditor
          ideaText={ideaText}
          selectedPhoto={selectedPhoto}
          onChangePhoto={() =>
            pickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
        />
      </div>
    </div>
  )
}
