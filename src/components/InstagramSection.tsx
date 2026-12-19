import { useRef, useState } from 'react'
import { PhotoPicker, type PhotoResult } from './PhotoPicker'
import { InstagramEditor } from './InstagramEditor'
import { MusicSuggestions } from './MusicSuggestions'

interface InstagramSectionProps {
  ideaText: string
  pushedText?: { id: number; text: string } | null
}

export function InstagramSection({ ideaText, pushedText }: InstagramSectionProps) {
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
          pushedText={pushedText}
          selectedPhoto={selectedPhoto}
          onChangePhoto={() =>
            pickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
        />
      </div>
      <div className="mt-10 border-t border-[#E7E2D8] pt-8">
        <h3 className="font-[Georgia,serif] text-lg font-normal text-[#1C1917]">
          Music
        </h3>
        <MusicSuggestions ideaText={ideaText} />
      </div>
    </div>
  )
}
