import { useRef, useState } from 'react'
import { PhotoPicker, type PhotoResult } from './PhotoPicker'
import { InstagramEditor } from './InstagramEditor'
import { MusicSuggestions } from './MusicSuggestions'
import { OutputCard } from './OutputCard'
import { CarouselMaker } from './CarouselMaker'
import { StyleStudio } from './StyleStudio'
import { MotionStudio } from './MotionStudio'

interface InstagramSectionProps {
  ideaId: string
  userId: string
  ideaText: string
  pushedText?: { id: number; text: string } | null
}

type HashtagCount = 0 | 3 | 5
type PostStyle = 'photo' | 'plate' | 'paper' | 'colour' | 'motion'

const HASHTAG_CHOICES: Array<{ value: HashtagCount; label: string }> = [
  { value: 0, label: 'No hashtags' },
  { value: 3, label: '3 hashtags' },
  { value: 5, label: '5 hashtags' },
]

const STYLES: Array<{ key: PostStyle; label: string; hint: string }> = [
  { key: 'photo', label: 'Photo', hint: 'Dark and cinematic: a black and white photo with your text over it.' },
  { key: 'plate', label: 'Plate', hint: 'Editorial: the photo on top, a paper panel with your text below.' },
  { key: 'paper', label: 'Paper', hint: 'Quiet: large type on warm paper. No photo needed. Also works as a Substack image.' },
  { key: 'colour', label: 'Colour', hint: 'Bold: a full block of your accent colour with light type.' },
  { key: 'motion', label: 'Motion', hint: 'A short video where the text appears line by line. Reels are what Instagram shows to people who do not follow you yet.' },
]

const blockClass = 'mt-10 border-t border-[#2A3841] pt-8'
const headingClass = 'font-[Georgia,serif] text-lg font-normal text-[#E9E4D8]'

export function InstagramSection({ ideaId, userId, ideaText, pushedText }: InstagramSectionProps) {
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoResult | null>(null)
  const [style, setStyle] = useState<PostStyle>('photo')
  const [hashtags, setHashtags] = useState<HashtagCount>(3)
  const [withCredit, setWithCredit] = useState(true)
  const pickerRef = useRef<HTMLDivElement>(null)

  const credit =
    selectedPhoto && withCredit ? `Photo: ${selectedPhoto.photographerName} on Unsplash` : ''
  const scrollToPicker = () =>
    pickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const activeStyle = STYLES.find((item) => item.key === style) ?? STYLES[0]

  return (
    <div>
      <div ref={pickerRef}>
        <PhotoPicker
          ideaText={ideaText}
          selectedPhoto={selectedPhoto}
          onSelectPhoto={setSelectedPhoto}
        />
      </div>

      <div className={blockClass}>
        <h3 className={headingClass}>Style</h3>
        <p className="mt-1 max-w-prose text-sm text-[#8795A0]">
          Rotate styles so your page stays varied but recognisable. They share the same type, accent
          colour and margins.
        </p>
        <div className="mt-4 flex gap-2 overflow-x-auto pb-1">
          {STYLES.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setStyle(item.key)}
              className={`shrink-0 cursor-pointer border px-4 py-2 text-sm ${
                style === item.key
                  ? 'border-[#D4A24A] text-[#E9E4D8]'
                  : 'border-[#2A3841] text-[#8795A0]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="mt-3 max-w-prose text-sm text-[#A9B4BB]">{activeStyle.hint}</p>

        <div className="mt-6">
          {style === 'photo' ? (
            <InstagramEditor
              ideaText={ideaText}
              pushedText={pushedText}
              selectedPhoto={selectedPhoto}
              onChangePhoto={scrollToPicker}
            />
          ) : style === 'motion' ? (
            <MotionStudio
              ideaText={ideaText}
              pushedText={pushedText}
              selectedPhoto={selectedPhoto}
              onChangePhoto={scrollToPicker}
            />
          ) : (
            <StyleStudio
              key={style}
              styleKey={style}
              ideaText={ideaText}
              pushedText={pushedText}
              selectedPhoto={selectedPhoto}
              onChangePhoto={scrollToPicker}
            />
          )}
        </div>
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
