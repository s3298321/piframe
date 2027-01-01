import type {
  ActiveOpenCourseView,
  CellExecution,
  CellRunRequest,
  CellTarget,
  CourseProgress,
  CourseSummary,
  CourseView,
  DocumentImportResult,
  DocumentSearch,
  DocumentSummary,
  DocumentView,
  ExerciseSession,
  ExerciseTarget,
  ExtensionRpcApi,
  ImportResult,
  NotebookDocument,
  NotebookEvent,
  NotebookSaveResult,
  NotebookStatus,
  OpenCourseNavigationTarget,
  PersonalCard,
  PomodoroCommand,
  PomodoroSettings,
  PomodoroState,
  ProjectTarget,
  ProjectWorkspace,
  PythonEnvironment,
  PythonEnvSelection,
  QuizVerdict,
  ReviewAnswer,
  ReviewCount,
  ReviewRating,
  ReviewSession,
  ReviewSummary,
  ReviewTarget,
  RunDataEvent,
  RunTestsResult,
  WriteExerciseResult
} from '../shared/types'
import {
  EVENT_COURSES_CHANGED,
  EVENT_DOCUMENTS_CHANGED,
  EVENT_ENV_CHANGED,
  EVENT_NAVIGATE,
  EVENT_NOTEBOOK,
  EVENT_POMODORO_CHANGED,
  EVENT_REVIEW_CHANGED,
  EVENT_RUN_DATA
} from '../shared/types'

export function createOpenCourseClient(rpc: ExtensionRpcApi) {
  return {
    setActiveView: (view: ActiveOpenCourseView) =>
      rpc.call<{ ok: true }>('context.setActiveView', view),
    consumePendingNavigation: () =>
      rpc.call<OpenCourseNavigationTarget | null>('opencourse.consumePendingNavigation'),

    // Courses
    listCourses: () => rpc.call<CourseSummary[]>('courses.list'),
    getCourse: (courseId: string) => rpc.call<CourseView | null>('courses.get', { courseId }),
    importCourseBytes: (bytes: Uint8Array) =>
      rpc.call<ImportResult>('courses.importBytes', { bytes }),
    removeCourse: (courseId: string) => rpc.call<{ ok: true }>('courses.remove', { courseId }),

    // Progress & Quiz
    getProgress: (courseId: string) => rpc.call<CourseProgress>('progress.get', { courseId }),
    touchCourse: (courseId: string) => rpc.call<CourseProgress>('progress.touchCourse', { courseId }),
    touchLesson: (courseId: string, moduleId: string, lessonId: string) =>
      rpc.call<CourseProgress>('progress.touchLesson', { courseId, moduleId, lessonId }),
    toggleLesson: (courseId: string, moduleId: string, lessonId: string) =>
      rpc.call<CourseProgress>('progress.toggleLesson', { courseId, moduleId, lessonId }),
    submitQuiz: (courseId: string, blockId: string, answers: string[]) =>
      rpc.call<QuizVerdict>('quiz.submit', { courseId, blockId, answers }),
    setExerciseDone: (courseId: string, blockId: string, done: boolean) =>
      rpc.call<CourseProgress>('exercise.setDone', { courseId, blockId, done }),
    getExerciseSolution: (courseId: string, blockId: string) =>
      rpc.call<string | null>('exercise.getSolution', { courseId, blockId }),

    // Python Environments
    discoverEnvs: () => rpc.call<PythonEnvironment[]>('env.discover'),
    validateEnv: (pythonPath: string, label?: string) =>
      rpc.call<{ environment: PythonEnvironment }>('env.validate', { pythonPath, label }),
    addCustomEnv: (pythonPath: string, label?: string) =>
      rpc.call<{ environment: PythonEnvironment }>('env.addCustom', { pythonPath, label }),
    removeCustomEnv: (pythonPath: string) =>
      rpc.call<{ removed: boolean }>('env.removeCustom', { pythonPath }),
    getEnvSelection: (courseId?: string | null) =>
      rpc.call<PythonEnvSelection>('env.getSelection', { courseId: courseId ?? null }),
    selectEnv: (courseId: string | null, pythonPath: string | null, setAsProjectDefault = false) =>
      rpc.call<PythonEnvSelection>('env.select', { courseId, pythonPath, setAsProjectDefault }),

    // Notebooks & Lesson Python Cells
    getNotebook: (courseId: string) => rpc.call<NotebookDocument>('notebook.get', { courseId }),
    saveNotebook: (
      courseId: string,
      revision: number,
      cells: Array<{ id: string; content: string; cellType?: 'code' | 'markdown' }>
    ) => rpc.call<NotebookSaveResult>('notebook.save', { courseId, revision, cells }),
    clearNotebookOutput: (courseId: string, cellId: string) =>
      rpc.call<NotebookDocument>('notebook.clearOutput', { courseId, cellId }),
    clearAllNotebookOutputs: (courseId: string) =>
      rpc.call<NotebookDocument>('notebook.clearAllOutputs', { courseId }),
    getNotebookStatus: (courseId: string) => rpc.call<NotebookStatus>('notebook.status', { courseId }),
    runPythonCell: (target: CellRunRequest, code?: string) =>
      rpc.call<CellExecution>('notebook.runCell', { target, code }),
    stopLessonCell: (target: CellTarget) =>
      rpc.call<{ ok: true }>('notebook.stopLessonCell', { target }),
    stopNotebook: (courseId: string, restart = false) =>
      rpc.call<NotebookStatus>('notebook.stopKernel', { courseId, restart }),
    interruptNotebook: (courseId: string) =>
      rpc.call<{ ok: true }>('notebook.interruptKernel', { courseId }),

    // Exercises
    openExercise: (target: ExerciseTarget) => rpc.call<ExerciseSession>('exercise.open', target),
    readExerciseFile: (target: ExerciseTarget) =>
      rpc.call<{ content: string; mtimeMs: number }>('exercise.read', target),
    writeExerciseFile: (
      target: ExerciseTarget,
      content: string,
      expectedMtimeMs: number | null
    ) =>
      rpc.call<WriteExerciseResult>('exercise.write', {
        ...target,
        content,
        expectedMtimeMs
      }),
    resetExerciseFile: (target: ExerciseTarget) =>
      rpc.call<{ content: string; mtimeMs: number }>('exercise.reset', target),
    runExerciseTests: (
      target: ExerciseTarget,
      content: string,
      expectedMtimeMs: number | null,
      cols = 80
    ) =>
      rpc.call<RunTestsResult>('exercise.runTests', {
        ...target,
        content,
        expectedMtimeMs,
        cols
      }),
    cancelExerciseRun: () => rpc.call<{ ok: true }>('exercise.cancelRun'),

    // Projects
    openProject: (target: ProjectTarget, recreate = false) =>
      rpc.call<ProjectWorkspace>('project.open', { ...target, recreate }),
    setProjectDone: (target: ProjectTarget, done: boolean) =>
      rpc.call<CourseProgress>('project.setDone', { ...target, done }),
    openProjectEditor: (target: ProjectTarget, editorId: string) =>
      rpc.call<{ ok: true }>('project.openEditor', { ...target, editorId }),

    // Documents
    listDocuments: () => rpc.call<DocumentSummary[]>('documents.list'),
    getDocument: (id: string) => rpc.call<DocumentView>('documents.get', { id }),
    importDocumentBytes: (filename: string, bytes: Uint8Array) =>
      rpc.call<DocumentImportResult>('documents.importBytes', { filename, bytes }),
    removeDocument: (id: string) => rpc.call<{ ok: true }>('documents.remove', { id }),
    renameDocument: (id: string, title: string) =>
      rpc.call<DocumentView>('documents.rename', { id, title }),
    updateDocumentOverview: (
      id: string,
      patch: { title?: string; description?: string; tags?: string[] }
    ) => rpc.call<DocumentView>('documents.updateOverview', { id, ...patch }),
    setDocumentPage: (id: string, page: number) =>
      rpc.call<{ ok: true }>('documents.setPage', { id, page }),
    setDocumentProgress: (id: string, page: number) =>
      rpc.call<DocumentView>('documents.setProgress', { id, page }),
    searchDocument: (id: string, query: string, cursor = 0) =>
      rpc.call<DocumentSearch>('documents.search', { id, query, cursor }),
    retryDocumentIndex: (id: string, password?: string) =>
      rpc.call<{ ok: true }>('documents.retryIndex', { id, password }),

    // Flashcards & Review
    getReviewSummary: (target: ReviewTarget) =>
      rpc.call<ReviewSummary>('review.getSummary', { target }),
    startReview: (target: ReviewTarget, count: ReviewCount) =>
      rpc.call<ReviewSession>('review.start', { target, count }),
    revealReviewAnswer: (sessionId: string, cardId: string) =>
      rpc.call<ReviewAnswer>('review.reveal', { sessionId, cardId }),
    rateReviewCard: (sessionId: string, cardId: string, rating: ReviewRating) =>
      rpc.call<ReviewSession>('review.rate', { sessionId, cardId, rating }),
    endReview: (sessionId: string) => rpc.call<{ ok: true }>('review.end', { sessionId }),
    resetCardProgress: (target: ReviewTarget, cardId: string) =>
      rpc.call<{ ok: true }>('review.resetCard', { target, cardId }),
    listPersonalCards: (target: ReviewTarget) =>
      rpc.call<PersonalCard[]>('personalCards.list', { target }),
    createPersonalCard: (target: ReviewTarget, question: string, answer: string) =>
      rpc.call<PersonalCard>('personalCards.create', { target, question, answer }),
    deletePersonalCard: (target: ReviewTarget, cardId: string) =>
      rpc.call<{ ok: true }>('personalCards.delete', { target, cardId }),

    // Pomodoro
    getPomodoroState: () => rpc.call<PomodoroState>('pomodoro.getState'),
    commandPomodoro: (command: PomodoroCommand) =>
      rpc.call<PomodoroState>('pomodoro.command', command),
    getPomodoroSettings: () => rpc.call<PomodoroSettings>('pomodoro.getSettings'),
    setPomodoroSettings: (settings: PomodoroSettings) =>
      rpc.call<PomodoroSettings>('pomodoro.setSettings', settings),

    // Events
    onCoursesChanged: (fn: () => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_COURSES_CHANGED) fn()
      }),
    onDocumentsChanged: (fn: (documentId?: string) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_DOCUMENTS_CHANGED) {
          const p = evt.payload as { documentId?: string } | undefined
          fn(p?.documentId)
        }
      }),
    onReviewChanged: (fn: (target?: ReviewTarget) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_REVIEW_CHANGED) fn(evt.payload as ReviewTarget | undefined)
      }),
    onNotebookEvent: (fn: (event: NotebookEvent) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_NOTEBOOK && evt.payload) fn(evt.payload as NotebookEvent)
      }),
    onRunData: (fn: (event: RunDataEvent) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_RUN_DATA && evt.payload) fn(evt.payload as RunDataEvent)
      }),
    onEnvChanged: (fn: (courseId?: string | null) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_ENV_CHANGED) {
          const p = evt.payload as { courseId?: string | null } | undefined
          fn(p?.courseId)
        }
      }),
    onNavigate: (fn: (target: OpenCourseNavigationTarget) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_NAVIGATE && evt.payload) {
          fn(evt.payload as OpenCourseNavigationTarget)
        }
      }),
    onPomodoroChanged: (fn: (state: PomodoroState) => void) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_POMODORO_CHANGED && evt.payload) {
          fn(evt.payload as PomodoroState)
        }
      })
  }
}

export type OpenCourseClient = ReturnType<typeof createOpenCourseClient>
