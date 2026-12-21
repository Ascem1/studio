import { useRef, useState } from 'react'
import { PhotoPicker, type PhotoResult } from './PhotoPicker'
import { InstagramEditor } from './InstagramEditor'
import { MusicSuggestions } from './MusicSuggestions'
import { OutputCard } from './OutputCard'
import { CarouselMaker } from './CarouselMaker'

interface InstagramSectionProps {
  ideaId: string
  userId: string
  ideaText: string
  pushedText?: { id: number; text: string } | null
}

type HashtagCount = 0 | 3 | 5

const HASHTAG_CHOICES: Array<{ value: HashtagCount; label: string }> = [
  { value: 0, label: 'No hashtags' },
  { value: 3, label: '3 hashtags' },
  { value: 5, label: '5 hashtags' },
]

const blockClass = 'mt-10 border-t border-[#2A3841] pt-8'
const headingClass = 'font-[Georgia,serif] text-lg font-normal text-[#E9E4D8]'

export function InstagramSection({ ideaId, userId, ideaText, pushedText }: InstagramSectionProps) {
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoResult | null>(null)
  const [hashtags, setHashtags] = useState<HashtagCount>(3)
  const [withCredit, setWithCredit] = useState(true)
  const pickerRef = useRef<HTMLDivElement>(null)

  const credit =
    selectedPhoto && withCredit ? `Photo: ${selectedPhoto.photographerName} on Unsplash` : ''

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

      <div className={blockClass}>
        <OutputCard
          ideaId={ideaId}
          userId={userId}
          platform="caption"
          title="Caption and hashtags"
          hint="Written to sit under your image without repeating it. Instagram now allows at most 5 hashtags, and they mainly label your post, so a few exact ones beat many."
          ideaText={ideaText}
          extraInput={`HASHTAGS: ${hashtags}`}
          copySuffix={credit || undefined}
          limit={2200}
          controls={
            <div className="flex flex-wrap items-center gap-2">
              {HASHTAG_CHOICES.map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  onClick={() => setHashtags(choice.value)}
                  className={`cursor-pointer border px-3 py-2 text-sm ${
                    hashtags === choice.value
                      ? 'border-[#D4A24A] text-[#E9E4D8]'
                      : 'border-[#2A3841] text-[#8795A0]'
                  }`}
                >
                  {choice.label}
                </button>
              ))}
              {selectedPhoto ? (
                <label className="flex cursor-pointer items-center gap-2 text-sm text-[#A9B4BB]">
                  <input
                    type="checkbox"
                    checked={withCredit}
                    onChange={(event) => setWithCredit(event.target.checked)}
                  />
                  Add photo credit when copying
                </label>
              ) : null}
            </div>
          }
        />
      </div>

      <div className={blockClass}>
        <h3 className={headingClass}>Carousel</h3>
        <CarouselMaker ideaText={ideaText} selectedPhoto={selectedPhoto} />
      </div>

      <div className={blockClass}>
        <h3 className={headingClass}>Music</h3>
        <MusicSuggestions ideaText={ideaText} />
      </div>
    </div>
  )
}
