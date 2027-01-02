export type * from './scene.ts';
export type * from './tessellator.ts';
export { idsNamed, type Named, type NamedKind } from './named.ts';
export { BackendError, type BackendErrorCode, failedPart, INVARIANT_WORDS, type InvariantCode, InvariantError,
  NotRigidError, PoolError, type PoolErrorCode, poolErrorIs, type PoolErrorFields, TessellationError, thrownData,
  type TidyStep } from './errors.ts';
export { NotAddedError } from '@ncotb/cad-brep';
export { sha256, sha256Js } from './sha256.ts';
export { inWorkerProcess, WORKER_PROCESS_MARK, workerProcessRss } from './worker-process.ts';
export { giveSceneIds, isNodeId, sceneNodes, type NodeAt } from './scene-ids.ts';
export { giveMeshIds, isMeshId } from './mesh-ids.ts';
export { appendScene, type Appended } from './append.ts';
export { copyStructure, type EditCode, type EditProblem, type EditResult, type Grafted, SceneEditor, sceneEditor,
  type SceneNodeRef } from './edit.ts';
export { IdMap, KeyIndex, pointKey } from './coincident.ts';
export { identity, multiply, scaling, Y_UP_METRES, yUpFrame, LENGTH_UNITS, type LengthUnitName, instances,
  partInstances, placedNumbers, type PlacedNumbers, dropUnplaced, keepDefinitions, sceneProblems, type SceneProblem,
  type SceneProblemKind, validate, type ComponentInstance,
  type PartInstance } from './walk.ts';
export { badFaces, FallbackTessellator, judgeResult, pastLimits, type Verdict } from './fallback.ts';
export { type EdgeJudgement, MESH_JUDGE_ERROR_WORDS, type MeshJudge, meshJudge, type MeshJudgement, MeshJudgeError,
  type MeshJudgeErrorCode, NO_MESH_JUDGE, requiredMeshJudge, setMeshJudge } from './mesh-judge.ts';
export { AREA_ORACLE_ERROR_WORDS, areaOracle, type AreaOracle, AreaOracleError, type AreaOracleErrorCode,
  type FaceArea, NO_AREA_ORACLE, ORACLE_DISAGREE, ORACLE_REPLACE, oracleAreas, oracleMeasures, setAreaOracle }
  from './area-oracle.ts';
export { edgeUsers, openEdges, openEdgesCount, openEdgesDiagnostic, openEdgesError, openEdgesMessage }
  from './open-edges.ts';
export { CAUSES_HEAD, coded, type CodedDiagnostic, type CriterionFaces, type CriterionFinding, type DefectEdgeUse,
  DIAGNOSTIC_MESSAGES, type DiagnosticCode, type DiagnosticData, EDGES_DESCRIBED, type FaceCause, type FaceDefect,
  hasCode, IDS_NAMED, KEPT_HEAD, type MeshProblem, messageOf, namedIds, problemsWords, type TargetWords,
  type Thrown } from './codes.ts';
export { type CoedgeRef, type EdgeTwiceWhy, type FaceLeftWhy, type FinLeftWhy, HEAL_MESSAGES, type HealDiagnosticData,
  healFix, type HealGrowth, type PcurveWhy, type ProjectionWhy, type Row, type StopRef, type TraceWhy }
  from './heal-codes.ts';
export { brepProblemWords, brepWords, type BrepProblem, IMPORT_MESSAGES, type ImportDiagnosticData,
  type NestedRepaired, type StyleByContext, type TessellatedProblem, type ThreeMfElement,
  type ThreeMfNamespace, type XmlProblem } from './import-codes.ts';
export { EXPORT_MESSAGES, type ExportDiagnosticData, type ManifoldProblem, manifoldWords, type PartNotWrittenWhy,
  type StepWriteProblem, WRITE_IDS_NAMED } from './export-codes.ts';
export { EDIT_MESSAGES, type EditDiagnosticData, type SceneNodeKind } from './edit-codes.ts';
export { KERNE_MESSAGES, KERNE_REFUSAL_WORDS, type KerneDiagnosticData, type KerneRefusal } from './kerne-codes.ts';
export { notManifoldCount, notManifoldData, notManifoldDiagnostic, notManifoldMessage, reported, shellDefects,
  shellsManifold, type ShellDefects } from './manifold.ts';
export { composeResults } from './compose.ts';
export { failedError, failedMessage, FILL_SKIP_WORDS, type FillSkip, faceTolerance, FILL_WIDTH, filledMessage,
  fillFaces, fillResult, type Filled, isFailedError } from './fill.ts';
export { AREA, CHECK, RECORDS_VERSION, composeRecords, edgeRecords, emptyEdgeRecords, faceRecords, ORIENTATION,
  recordEdgesAgain, type RecordInputs, hasValue, recordFilled, recordAcross, recordOriented, recordsFromJson,
  recordSewn, recordsJson }
  from './records.ts';
export { MESH_RECORDS_ATTRIBUTE, MESH_RECORDS_TAG, MESH_RECORDS_TEXT_VERSION, type MeshRecords,
  type MeshRecordsRefusal, meshRecordsFromJson, meshRecordsFromText, meshRecordsJson, meshRecordsText,
  statedAccuracyFrom, tessParamsFrom } from './mesh-records.ts';
export { chooseFace, type ClassifyContext, classify, classifyAll, compareFaces, CRITERIA, type Criterion,
  type CriterionClass, deflectionFor, describeTarget, distanceLimit, edgesByFace, type FaceClass, type FaceClasses,
  H_FLOOR, H_MULTIPLE, type Level, MS_PER_EXPECTED_TRIANGLE,
  modelSize, resolveTarget, type Target, TARGET_NAMES, type TargetName, TARGETS, targetTimeoutMs, wantsFallback }
  from './targets.ts';
export { APPEARANCE_VERSION, appearanceEdits, type AppearanceEditOptions, type AppearanceEdits, type AppearanceEntry,
  type AppearanceFile, AppearanceKeys, type AppearanceOverride, DEFAULT_PART_COLOR, DEFAULT_REVEAL_ALPHA,
  type KeyTarget, otherModel, readAppearance, writeAppearance } from './appearance.ts';
export { applyFailing, FAILING_PARTS, type FailingApplied, type FailingParts, failingParts, notManifoldParts }
  from './failing.ts';
export { type CountExpected, type ExpectedFrom, type TriageCounts, type TriageInput, type TriageOutput, triagePart,
  type TriageRequest } from './triage.ts';
export { earsOf, JOIN_CORNER, JOIN_SKIP_WORDS, JOIN_SNAP, type JoinSkip, joinedMessage, joinEdges, joinResult,
  type Joined, POLYGON_MOST, type SplitFlipsWhy } from './join.ts';
export { dispatchFirst, dispatchOrder, type PartOrder } from './order.ts';
export { partFeed, type PartFeed } from './feed.ts';
export { partMeter, spanOf, workTimes, type PartMeter, type WorkTimes } from './work.ts';
export { manyFacesGap, manyFacesMessage, ZIP_SPLIT_CORNERS, ZIP_WIDTH, type ZipBand, type Zipped, type ZipSkip,
  zipFaces, zipJoin, zippedMessage, zipResult, zipSkipWords } from './zip.ts';
export { measureHere, measureJob, type MeasureRequest, type MeasureRunner, measureScene, type MeasureSceneOptions,
  ORACLE_MEASURED, type PartMeasurer, poolMeasurer } from './measure.ts';
export { sourceBrepHash } from './brep-hash.ts';
export { type JudgedMesh, type JudgeMeshRequest, judgeMeshHere, judgeMeshJob, type JudgeRunner, type MeshJudger,
  poolJudge } from './judge-mesh.ts';
export { poolTidier, type Tidied, type Tidier, tidyHere, tidyingOf, tidyJob, type TidyOptions, type TidyRequest,
  tidyResult, type TidyRunner, tidySteps } from './tidy.ts';
export { DETAIL_TIERS, DETAIL_WORK_PER_ROW, detailMatchJob, type DetailMatchInput, type DetailMatchOutput,
  type DetailSide, DETAIL_FALLBACK_TOLERANCE, matchPartDetails, OVERLAP_SAMPLES } from './detail-match.ts';
export { anchoredMatchJob, type AnchoredMatchInput, detailEvidence, type DetailEvidence, type DetailEvidenceInput,
  detailEvidenceJob, type DetailEvidenceOutput, matchAnchoredDetails, ROUND_DIGITS, VS_CAP } from './detail-anchors.ts';
export { againstHealedMessage, orientResult, shellsOriented, type Turned, turnedMessage, woundClosed, wrongShells }
  from './orient.ts';
export { meshingLimits, TARGET_SLOTS, tessellateScene, tessellationParameters, toMesh, type TessellateOptions,
  type TessellateResult, timeLimited } from './tessellate.ts';
export { chooseFileMeshes, type FileChoice, type FileChoiceOptions, type FileJudgeOptions, judgeFileMeshes }
  from './file-choice.ts';
export { buildMesh, type RawMesh } from './build-mesh.ts';
export { float32Text, numberText } from './float-text.ts';
export { faceOutlines, type FaceOutlines, MAX_OUTLINE_POINTS, type OutlineOptions } from './outlines.ts';
export { DEFAULT_MESH_PROFILE, EDGE_ANGLE_RATIO, edgeAngle, MESH_PROFILE_NAMES, MESH_PROFILES, meshDeflections,
  meshProfileOf, type Deflections, type FullDeflections, type MeshProfile } from './profiles.ts';
export { BOUNDARY_SLACK, dropDegenerate, EXCESS_FRACTION, faceFailures, manifoldProblems,
  MAX_PLAUSIBLE_AREA, MISSING_FRACTION, orientShells, partMeshesMapped, scaleMesh, scalePart, weld,
  dropSourceDegenerate, type FaceFailure } from './mesh.ts';
export { checkSplitOf, classesByPosition, faceNeighbours, fansOf, mergedIndices, mergePairs, representative,
  splitAfterCollapse, splitAfterCopies, splitAfterRenumber, splitAfterTouch, splitByPosition, splitConcat, splitPerFan,
  topologyProblems, vertexFaces, withSplit, type SplitClasses, type SplitOfBy, type SplitOfProblem } from './split.ts';
export { dequantizePositions, dropCollapsed, firstUseOrder, GRID_FRACTION, gridAdmits, gridError, narrowIndices,
  octDecode, octEncode, permuteVertices, positionGrid, type Quantization, quantizePositions, renumberIndices,
  reorderForCache } from './thin.ts';
export { fatMesh, floatNormals, floatPositions, type PlainMesh, poolThinner, positionError, type SourceThinOptions,
  thinJob, type Thinner, thinMesh, type ThinOptions, thinSourceMeshes, type ThinRequest, type ThinRunner, vertexCount,
  wideIndices } from './thin-mesh.ts';
export { exportView, placedName, pruneView, type ExportBare, type ExportNode, type ExportPart, type ExportView,
  type ExportViewOptions, type Look } from './export.ts';
export { closeTransforms, isOurTree, MM_Z_UP, propertiesFrom, sceneFromTree, type TreeExtras, type TreeMaterial,
  type TreeMesh, type TreeNode } from './tree-import.ts';
export { escapeSegment, findPath, pathOf, segmentsOf, TreePaths, type TreeNodeRef } from './tree-paths.ts';
export { subScene } from './sub-scene.ts';
export { viewDifferences, type CompareOptions } from './compare.ts';
export { boundsFrom, boundsJson, sceneJson, measuresFrom, measuresJson, partExtras, placementFrom,
  placementJson, unitFrom } from './measures.ts';
export { countTransform, describeTransforms, noTransformCounts, TRANSFORM_KINDS, TRANSFORM_TOLERANCE, transformKinds,
  transformUse, describeStretched, stretchWords, type TransformCounts, type TransformKind, type TransformUse } from
  './transforms.ts';
export { rigidPart, rigidPlacements } from './rigid.ts';
export { isLinearStretch, stretchMesh, stretchPart } from './stretch.ts';
export { dropEmptyAssemblies, dropEmptyComponents } from './empty.ts';
export { assertRigid, isRigid, SceneBuilder } from './scene-builder.ts';
export { AUTHOR_PLACEHOLDERS, authorOf, GENERATORS, standardMetadata, type StandardMetadata } from './file-metadata.ts';
export { around, boundScene, boxesSphere, boxMeshes, grow, meshBox, sceneBounds } from './bounds.ts';
export { drain, paced } from './steps.ts';
export { isLeaf, leafParts } from './leaf.ts';
