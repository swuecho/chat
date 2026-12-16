import { displayLocaleDate, formatYearMonth } from '@/utils/date'
import type { SnapshotListHttpResponse } from '@/api/generated_client'

type SnapshotListItem = SnapshotListHttpResponse['items'][number]

export function generateAPIHelper(uuid: string, apiToken: string, origin: string) {
  const data = {
    message: 'Your message here',
    snapshot_uuid: uuid,
    stream: false,
  }
  return `curl -X POST ${origin}/api/chatbot -H "Content-Type: application/json" -H "Authorization: Bearer ${apiToken}" -d '${JSON.stringify(data)}'`
}

function getPostLinks(posts: SnapshotListItem[], typ: 'chatbot' | 'snapshot') {
  return posts
    .filter(post => post.typ === typ)
    .map((post): Snapshot.PostLink => ({
      uuid: post.uuid,
      date: displayLocaleDate(post.createdAt),
      title: post.title,
    }))
}

function postsByYearMonthTransform(posts: Snapshot.PostLink[]) {
  const init: Record<string, Snapshot.PostLink[]> = {}
  return posts.reduce((acc, post) => {
    const yearMonth = formatYearMonth(new Date(post.date))
    if (!acc[yearMonth])
      acc[yearMonth] = []

    acc[yearMonth].push(post)
    return acc
  }, init)
}

export function getSnapshotPostLinks(snapshots: SnapshotListItem[]): Record<string, Snapshot.PostLink[]> {
  return postsByYearMonthTransform(getPostLinks(snapshots, 'snapshot'))
}

export function getBotPostLinks(bots: SnapshotListItem[]): Record<string, Snapshot.PostLink[]> {
  return postsByYearMonthTransform(getPostLinks(bots, 'chatbot'))
}
