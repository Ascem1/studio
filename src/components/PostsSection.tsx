import { OutputCard } from './OutputCard'

interface PostsSectionProps {
  ideaId: string
  userId: string
  ideaText: string
}

export function PostsSection({ ideaId, userId, ideaText }: PostsSectionProps) {
  return (
    <div className="space-y-12">
      <OutputCard
        ideaId={ideaId}
        userId={userId}
        platform="facebook"
        title="Facebook post"
        hint="Reshaped for the feed: the sharpest line first, short paragraphs, your own words."
        ideaText={ideaText}
      />
      <OutputCard
        ideaId={ideaId}
        userId={userId}
        platform="notes"
        title="Substack Note"
        hint="One observation in its tightest form, with a first line that stands alone."
        ideaText={ideaText}
        limit={500}
      />
    </div>
  )
}
