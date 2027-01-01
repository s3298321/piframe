/**
 * File-backed FSRS spaced-repetition review & personal flashcards service.
 * Stores all states in `flashcards.json` under each course or document directory (zero DB).
 */
import { randomUUID } from 'node:crypto'
import type {
  Flashcard,
  PersonalCard,
  ReviewAnswer,
  ReviewCount,
  ReviewRating,
  ReviewSession,
  ReviewSummary,
  ReviewTarget,
  StoredCardState
} from '../shared/types'
import { lessonKey } from '../core/manifest'
import { normalizeReviewTarget, validateCardText } from '../core/personal-cards'
import {
  deserializeCard,
  previewIntervals,
  REVIEW_RATINGS,
  reviewQueue,
  scheduleCard,
  serializeCard,
  summarizeReview,
  type ReviewCandidate
} from '../core/review'
import type { CourseService } from './course-service'
import type { DocumentService } from './document-service'
import {
  atomicWriteJson,
  courseFlashcardsPath,
  documentFlashcardsPath,
  readJsonFile
} from './paths'

export interface StoredFlashcardsFile {
  version: 1
  /** Default course card FSRS states keyed by cardId. */
  states: Record<string, { state: StoredCardState; version: number }>
  /** Personal cards for this course or document. */
  personal: PersonalCard[]
}

interface Candidate extends ReviewCandidate {
  card: Flashcard
  lessonId: string
  lessonTitle: string
  version: number
}

interface ActiveReviewSession {
  id: string
  target: ReviewTarget
  title: string
  queue: string[]
  index: number
  revealed: boolean
  ratings: Record<ReviewRating, number>
}

function emptyFlashcardsFile(): StoredFlashcardsFile {
  return { version: 1, states: {}, personal: [] }
}

export class ReviewService {
  private readonly projectPath: string
  private readonly courses: CourseService
  private readonly documents: DocumentService
  private readonly onReviewChanged?: (target: ReviewTarget) => void
  private readonly sessions = new Map<string, ActiveReviewSession>()

  constructor(options: {
    projectPath: string
    courses: CourseService
    documents: DocumentService
    onReviewChanged?: (target: ReviewTarget) => void
  }) {
    this.projectPath = options.projectPath
    this.courses = options.courses
    this.documents = options.documents
    this.onReviewChanged = options.onReviewChanged
  }

  private filePathFor(target: ReviewTarget): string {
    return target.kind === 'course'
      ? courseFlashcardsPath(this.projectPath, target.id)
      : documentFlashcardsPath(this.projectPath, target.id)
  }

  private readStore(target: ReviewTarget): StoredFlashcardsFile {
    const raw = readJsonFile<Partial<StoredFlashcardsFile>>(this.filePathFor(target))
    if (!raw || typeof raw !== 'object') return emptyFlashcardsFile()
    return {
      version: 1,
      states: raw.states && typeof raw.states === 'object' ? raw.states : {},
      personal: Array.isArray(raw.personal) ? raw.personal : []
    }
  }

  private writeStore(target: ReviewTarget, data: StoredFlashcardsFile): void {
    atomicWriteJson(this.filePathFor(target), data)
    this.onReviewChanged?.(target)
  }

  private resolveTarget(raw: string | ReviewTarget): { target: ReviewTarget; title: string } {
    const target = typeof raw === 'string' ? { kind: 'course' as const, id: raw } : normalizeReviewTarget(raw)
    if (target.kind === 'course') {
      const course = this.courses.getFullCourse(target.id)
      if (!course) throw new Error('This course is no longer in your library.')
      return { target, title: course.title }
    }
    const doc = this.documents.getDocument(target.id)
    return { target, title: doc.title }
  }

  private candidates(target: ReviewTarget): Candidate[] {
    const store = this.readStore(target)
    const cards: Candidate[] = []

    if (target.kind === 'course') {
      const course = this.courses.getFullCourse(target.id)
      if (!course) throw new Error('This course is no longer in your library.')
      const completed = new Set(this.courses.getProgress(target.id).completedLessons)
      for (const mod of course.modules) {
        if (mod.type === 'project') continue
        for (const lesson of mod.lessons) {
          for (const card of lesson.flashcards ?? []) {
            const saved = store.states[card.id]
            cards.push({
              id: card.id,
              card,
              lessonId: lesson.slug,
              lessonTitle: lesson.title,
              order: cards.length,
              eligible: completed.has(lessonKey(mod.slug, lesson.slug)),
              version: saved?.version ?? 0,
              state: saved?.state ? deserializeCard(saved.state) : undefined
            })
          }
        }
      }
    }

    for (const personal of store.personal) {
      cards.push({
        id: personal.id,
        card: {
          id: personal.id,
          question: personal.question,
          answer: personal.answer
        },
        lessonId: '',
        lessonTitle: 'Personal card',
        source: 'personal',
        order: cards.length,
        eligible: true,
        version: personal.version ?? 0,
        state: personal.state ? deserializeCard(personal.state) : undefined
      })
    }

    return cards
  }

  getSummary(rawTarget: string | ReviewTarget, now = new Date()): ReviewSummary {
    const { target } = this.resolveTarget(rawTarget)
    return summarizeReview(this.candidates(target), now)
  }

  listPersonalCards(rawTarget: ReviewTarget): PersonalCard[] {
    const { target } = this.resolveTarget(rawTarget)
    return this.readStore(target).personal
  }

  createPersonalCard(
    rawTarget: ReviewTarget,
    question: string,
    answer: string,
    source?: string
  ): PersonalCard {
    const { target } = this.resolveTarget(rawTarget)
    const q = validateCardText(question, 'Question')
    const a = validateCardText(answer, 'Answer')
    const store = this.readStore(target)
    const card: PersonalCard = {
      id: randomUUID(),
      target,
      question: q,
      answer: a,
      createdAt: new Date().toISOString(),
      ...(source ? { source } : {}),
      version: 0
    }
    store.personal.push(card)
    this.writeStore(target, store)
    return card
  }

  deletePersonalCard(rawTarget: ReviewTarget, cardId: string): void {
    const { target } = this.resolveTarget(rawTarget)
    const store = this.readStore(target)
    const next = store.personal.filter((c) => c.id !== cardId)
    if (next.length !== store.personal.length) {
      store.personal = next
      this.writeStore(target, store)
    }
  }

  resetCardProgress(rawTarget: string | ReviewTarget, cardId: string): void {
    const { target } = this.resolveTarget(rawTarget)
    const store = this.readStore(target)
    const personal = store.personal.find((c) => c.id === cardId)
    if (personal) {
      delete personal.state
      personal.version = (personal.version ?? 0) + 1
      this.writeStore(target, store)
      return
    }
    if (store.states[cardId]) {
      delete store.states[cardId]
      this.writeStore(target, store)
    }
  }

  private buildSessionView(session: ActiveReviewSession, now: Date): ReviewSession {
    const cards = this.candidates(session.target)
    const current = cards.find((c) => c.id === session.queue[session.index])
    return {
      id: session.id,
      target: session.target,
      title: session.title,
      courseId: session.target.id,
      courseTitle: session.title,
      total: session.queue.length,
      reviewed: session.index,
      ratings: { ...session.ratings },
      summary: summarizeReview(cards, now),
      card: current
        ? {
            id: current.id,
            question: current.card.question,
            image: current.card.image,
            source: current.source ?? 'default',
            sourceLabel: current.lessonTitle,
            lessonId: current.lessonId,
            lessonTitle: current.lessonTitle,
            early: Boolean(current.state && current.state.due > now)
          }
        : null
    }
  }

  startSession(
    rawTarget: string | ReviewTarget,
    count: ReviewCount,
    now = new Date()
  ): ReviewSession {
    if (![10, 15, 20].includes(count)) {
      throw new Error('Choose 10, 15, or 20 cards.')
    }
    const { target, title } = this.resolveTarget(rawTarget)
    const cards = this.candidates(target)
    const queue = reviewQueue(cards, count, now)
    if (!queue.length) {
      throw new Error(
        target.kind === 'document'
          ? 'Create personal flashcards first to start reviewing.'
          : 'Complete a lesson or create personal flashcards to unlock review.'
      )
    }
    const session: ActiveReviewSession = {
      id: randomUUID(),
      target,
      title,
      queue,
      index: 0,
      revealed: false,
      ratings: { again: 0, hard: 0, good: 0, easy: 0 }
    }
    this.sessions.set(session.id, session)
    return this.buildSessionView(session, now)
  }

  revealAnswer(sessionId: string, cardId: string, now = new Date()): ReviewAnswer {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('This review session has ended. Start another session.')
    const current = this.candidates(session.target).find((c) => c.id === cardId)
    if (session.queue[session.index] !== cardId || !current) {
      throw new Error('This card is no longer active in this session.')
    }
    session.revealed = true
    return {
      answer: current.card.answer,
      intervals: previewIntervals(current.state, now)
    }
  }

  rateCard(
    sessionId: string,
    cardId: string,
    rating: ReviewRating,
    now = new Date()
  ): ReviewSession {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('This review session has ended. Start another session.')
    if (!REVIEW_RATINGS.includes(rating)) throw new Error('Invalid review rating.')
    if (!session.revealed) throw new Error('Reveal the answer before rating this card.')

    const current = this.candidates(session.target).find((c) => c.id === cardId)
    if (session.queue[session.index] !== cardId || !current) {
      throw new Error('This card is no longer active in this session.')
    }

    const result = scheduleCard(current.state, rating, now)
    const serialized = serializeCard(result.card)
    const store = this.readStore(session.target)

    if (current.source === 'personal') {
      const targetCard = store.personal.find((c) => c.id === cardId)
      if (!targetCard) throw new Error('This personal card was deleted.')
      targetCard.state = serialized
      targetCard.version = (targetCard.version ?? 0) + 1
    } else {
      store.states[cardId] = {
        state: serialized,
        version: (store.states[cardId]?.version ?? 0) + 1
      }
    }
    this.writeStore(session.target, store)

    session.index += 1
    session.revealed = false
    session.ratings[rating] += 1
    return this.buildSessionView(session, now)
  }

  endSession(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  invalidateTarget(targetId: string): void {
    for (const [id, session] of this.sessions) {
      if (session.target.id === targetId) this.sessions.delete(id)
    }
  }
}
