export {
  type BlueprintLessonPlan,
  type BlueprintUnitPlan,
  type CourseSummary,
  generateBlueprint,
  type LessonEntry,
} from './blueprints.js';
export {
  type CalcVerifyParams,
  CalcVerifyParamsSchema,
  type CalcVerifyResult,
  CalcVerifyResultSchema,
  calcVerify,
} from './calc-verify.js';
export { BAYES_DEMO_ID, demoCourses, TRANSFORMER_DEMO_ID } from './demo-courses.js';
export {
  COPPERPLATE_PALETTE,
  COPPERPLATE_STYLE_PROMPT,
  type GraphGenerationOptions,
  type GraphGenerationResult,
  type GraphGenerator,
  type GraphGeneratorContext,
  type GraphRequest,
  generateGraph,
} from './graph-generator.js';
export {
  type CopperplateDiagramSpec,
  CopperplateDiagramSpecSchema,
  compileCopperplateDiagram,
} from './graph-ir.js';
export {
  type Foundation,
  type FoundationStep,
  type GoalStep,
  INTAKE_LIMITS,
  type IntakeAnswers,
  IntakeGenerateSchema,
  type IntakeNext,
  IntakeNextSchema,
  IntakeStartSchema,
  nextIntake,
  startIntake,
} from './intake.js';
export { buildInterruptQueue, classifyInterrupt } from './interrupt-scripts.js';
export {
  type LessonBeat,
  type LessonMetadata,
  type LessonScript,
  LessonScriptSchema,
  projectKeypointProgress,
  readCurrentLessonBeat,
  readLessonBeat,
  readLessonGeneration,
  stateAfterScriptBeat,
  validateLessonScript,
} from './lesson-playback.js';
export type {
  ByokInput,
  ModelCatalogEntry,
  ModelChoice,
  ModelConnectionInput,
  ModelSettings,
  ModelStatus,
} from './model-protocol.js';
export {
  evaluateOfflineQuality,
  type OfflineQualityReport,
  type SessionQuality,
} from './offline-gate.js';
export {
  emptyOfflineAnswers,
  OFFLINE_DIMENSION_IDS,
  OFFLINE_DIMENSIONS,
  OFFLINE_QUESTION_IDS,
  type OfflineQuestion,
  scoreOfflineAnswers,
} from './offline-rubric.js';
export { offlineLesson } from './offline-scripts.js';
export {
  assertJudgeTextSafe,
  type DialogueEvent,
  type EvidenceMessage,
  JudgeProjectionError,
  type PlayedDialogue,
  type PublicDialogueTurn,
  projectActionsToPublicDialogue,
  projectEvidenceMessages,
  projectPlayedDialogue,
} from './projection.js';
export {
  type Action,
  type ActionBatch,
  ActionBatchSchema,
  type ActionKind,
  ActionSchema,
  AskActionSchema,
  BoardActionSchema,
  type CourseBlueprint,
  CourseBlueprintSchema,
  type DepthTag,
  DepthTagSchema,
  GraphActionSchema,
  GraphDiagramSchema,
  HighlightActionSchema,
  type Keypoint,
  KeypointCompleteActionSchema,
  KeypointSchema,
  type LessonRef,
  LessonRefSchema,
  NewColumnActionSchema,
  NewPageActionSchema,
  PROTOCOL_VERSION,
  SpeakActionSchema,
  type TeachingStage,
  TeachingStageSchema,
  type Unit,
  UnitSchema,
  validateActions,
  validateBlueprint,
} from './protocol.js';
export {
  applySessionEvent,
  decideSession,
  projectOptionalSessionKeypoints,
  projectPlayedActions,
  projectSessionSnapshot,
  projectSessionTrace,
  reduceSession,
  SESSION_EVENT_VERSION,
  type SessionAggregate,
  type SessionCommand,
  type SessionCreatedPayload,
  type SessionDecision,
  type SessionError,
  type SessionEvent,
  type SessionResumeReceipt,
  type SessionScriptUpdatedPayload,
} from './session-events.js';
export type {
  InterruptIntent,
  LessonEnd,
  LessonRecord,
  LessonTraceSpan,
  PlaybackProgressResult,
  PlaybackWriteReceipt,
  SessionSnapshot,
  SessionTrace,
} from './session-protocol.js';
export {
  LessonEndSchema,
  LessonRecordSchema,
  readLessonEnd,
  SessionSnapshotSchema,
} from './session-protocol.js';
export {
  canTransition,
  type InterruptResult,
  reduceTeachingStage,
  type StageProgress,
  stateAfterBeat,
  type TeachingState,
  type TeachingTransition,
  teachingStages,
  truncateOnInterrupt,
} from './state.js';
export { sanitizeSvg } from './static-svg.js';
export {
  type LessonBasis,
  LessonBasisSchema,
  type TeacherDiagnosis,
  type TeacherSilentDrops,
  type TeacherTurnTrace,
} from './teacher-protocol.js';
