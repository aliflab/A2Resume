import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import { recoverBaseline, rescoreCurrentResume } from '../services/currentResume.js';
import {
  PERSISTED_FIELD_NAMES,
  RESET_SIGNAL_NAME,
  SESSION_STORAGE_NAME,
  UNVERSIONED,
  announceReset,
  clearSession,
  freshProvenance,
  loadSession,
  saveSession,
} from '../services/sessionPersistence.js';
import { storageKey } from '../services/storageService.js';
import { fingerprint } from '../utils/artefactFingerprint.js';
import { normaliseSkill } from '../utils/skillSynonyms.js';
import { mergeMatchBatch, removeMatchResult } from '../services/matchRunner.js';
import {
  NEW_ENTRY_INDEX,
  applyChangeEdit,
  applyTailoredEdit,
  applyTailoredEntryAdd,
  applyTailoredEntryRemoval,
  dropPendingDraft,
  isDraftAddress,
  putPendingDraft,
  recordManualEdit,
  reindexRowsAfterInsertion,
  reindexRowsAfterRemoval,
} from '../services/tailoredEdits.js';

/**
 * The single global store for the app. useReducer + Context only --
 * do not introduce Redux, Zustand, or any other state library.
 *
 * EVERY PAGE MUST TOLERATE EMPTY STATE.
 * There are no route guards, so any page can be loaded cold with nothing but
 * `initialState` -- a bookmarked /analyze, a first visit, a session that was
 * cleared, or stored data that was missing or corrupt. The pipeline slice is
 * persisted (sessionPersistence.js) so a reload usually restores it, but
 * "usually" is not a guarantee: guard every read. `null` for "not produced
 * yet" is a normal value here, not an error condition.
 */
export const initialState = {
  /** Raw resume text, before parsing. Kept so a re-run needs no re-upload. */
  resumeText: '',
  /** Parsed resume object from parseResumeWithAI. Any key may be absent. */
  resume: null,

  /**
   * Lines holding words the source text never had, from the parser's
   * transcription check: `{ path, text, unsupportedWords }[]`. For the user to
   * read on Analyze; nothing else reads it.
   */
  fidelityWarnings: null,

  /** Raw job description text, however it was obtained. */
  jobDescription: '',
  /** Parsed JD object from parseJobDescriptionWithAI. Any key may be absent. */
  parsedJD: null,

  /**
   * Output of analyzeCompetencyGaps / calculateATSScore for the CURRENT resume
   * (currentResume.js): the tailored copy when one exists, otherwise `resume`.
   * Recomputed by the reducer whenever the current resume changes -- see
   * RESCORING_ACTIONS below. Never stale relative to what Export prints.
   */
  gapAnalysis: null,
  atsScore: null,

  /**
   * The same two, as the Input run first computed them against the original
   * parse. A permanent baseline for "before tailoring": set once per run and
   * never recomputed. Often the very same objects as the current pair (no
   * tailoring yet), which is how persistence stores them only once.
   */
  originalGapAnalysis: null,
  originalAtsScore: null,

  /**
   * Output of tailorResumeWithAI, after mergeNonDestructiveResume has run.
   * Kept separate from `resume` on purpose: the original parse stays intact so
   * a tailoring pass can be reviewed, rejected, or re-run without re-uploading.
   */
  tailoredResume: null,
  /** The model's before/after log for the tailoring pass. */
  changesLog: null,
  /** What the merge safety net had to correct in the model's output. */
  tailorCorrections: null,
  /**
   * Which parts of `tailoredResume` the user has edited by hand since the
   * pass: `[{ section, index, label }]`, one row per part. Null means no
   * edits. Discarding or replacing the pass clears it, and says so first --
   * this is what lets Tailor and Input name the edits they would throw away.
   */
  tailorManualEdits: null,

  /**
   * Editor content typed but not yet saved: `[{ section, index, value }]`,
   * null when nothing is open. Autosaved on a debounce so a crash or a reload
   * does not silently lose typing -- see tailoredEdits.js.
   *
   * A draft is explicitly NOT part of the resume. Export never prints it and
   * the scorer never sees it; only UPDATE_TAILORED_SECTION (Save) moves
   * content into `tailoredResume`, and only that triggers a rescore.
   */
  draftEdits: null,

  /**
   * The generated cover letter and everything that travels with it:
   * `{ body, tone, length, grounding, lengthCheck, resumeFingerprint,
   *    jdFingerprint, provider, model, edited, generatedAt, ... }`.
   * Null until one is generated. Built by `coverLetterGenerator`.
   *
   * IT IS A SIBLING OF THE RESUME, NOT PART OF IT. Nothing scores it, the
   * resume export never reads it, and it is never an input to
   * `mergeNonDestructiveResume`. It is derived FROM the current resume, which is
   * why it carries `resumeFingerprint`: a letter cannot be kept in sync by
   * enumerating the actions that change the resume (that list is
   * RESCORING_ACTIONS, and it exists because such lists get forgotten), so
   * staleness is detected by comparing the fingerprint instead. See
   * `isCoverLetterStale`. Nothing here auto-discards or auto-regenerates it --
   * regenerating is a real paid AI call, so it is always the user's choice.
   */
  coverLetter: null,

  /**
   * The Match batch's INPUT: `[{ id, label, text, url, source, status, error }]`,
   * null when empty. Built by `matchRunner.createPosting`.
   *
   * Kept separate from `matchResults` on purpose. This is editable user input --
   * pasted or fetched job descriptions, and the nicknames given to them -- and it
   * survives a run so a batch can be re-run, or one posting fixed and the batch
   * run again, without re-pasting everything. It holds the raw JD text, which is
   * the largest thing in the Match slice and the reason a result row does not
   * also carry it.
   */
  matchPostings: null,

  /**
   * The Match batch's OUTPUT:
   * `{ results: [...], resumeFingerprint, ranAt, provider, completed, failed }`,
   * null until a batch has run. Built by `matchRunner.runMatchBatch`.
   *
   * ONE fingerprint for the whole batch, not one per row: every row was scored
   * against the same resume in the same run, so no state exists in which some
   * rows are stale and others are not. See `isMatchStale`.
   *
   * Each row is an AI call the user paid for, so nothing here discards a batch
   * silently -- the staleness notice offers a re-run and waits.
   */
  matchResults: null,

  /**
   * Where each artefact came from, for display and for deciding whether a
   * re-run is cheap. Not load-bearing -- nothing branches on it.
   */
  sources: {
    resume: null, // 'pdf' | 'paste'
    jobDescription: null, // 'url' | 'paste'
    resumeFileName: null,
    jobDescriptionUrl: null,
    provider: null, // the provider that produced the current artefacts
  },

  settings: {
    /** Provider chosen for the next run. Persisted choice lives in Settings. */
    provider: null,
    /** Export's PDF layout, an id from resumeTemplates.js. null = the default. Survives CLEAR_ANALYSIS. */
    resumeTemplate: null,
    /** Designer's accent colour, an id from resumeDesign.js. null = the template's own. */
    resumeAccent: null,
    /** Designer's font family, an id from resumeDesign.js. null = the template's own. */
    resumeFont: null,
  },

  /**
   * Which build produced this session's artefacts, and whether the user has
   * dismissed the notice about it. `{ builtWith, noticeDismissedFor }`, both
   * strings or null. See ARTEFACT_VERSION in sessionPersistence.js: it is
   * restamped only when the artefacts are replaced wholesale (CLEAR_ANALYSIS,
   * RESET), never by an ordinary save.
   */
  provenance: freshProvenance(),

  ui: {
    status: 'idle', // 'idle' | 'running' | 'done' | 'error'
    /** Which pipeline step is in flight; null when not running. */
    stage: null,
    /** { message, code, kind, isAuth } -- never a raw Error object. */
    error: null,
    /**
     * Why a stored session could NOT be restored: 'incompatible' (a different
     * SESSION_VERSION) or 'corrupt', else null. Set once by hydrate. The entry
     * itself is gone by then -- the first save of the empty store removes it --
     * so this notice is the only trace, and it is not persisted.
     */
    restoreIssue: null,
  },
};

/**
 * The pipeline steps, in order. Exported so the progress indicator and the
 * runner agree on the list rather than each keeping its own copy.
 */
export const PIPELINE_STAGES = [
  { id: 'parseResume', label: 'Reading your resume' },
  { id: 'parseJD', label: 'Reading the job description' },
  { id: 'gapAnalysis', label: 'Comparing against the role' },
  { id: 'atsScore', label: 'Scoring for ATS' },
];

export const ACTIONS = {
  RESET: 'reset',
  HYDRATE: 'hydrate',

  SET_RESUME_TEXT: 'set_resume_text',
  SET_RESUME: 'set_resume',
  SET_JOB_DESCRIPTION: 'set_job_description',
  SET_PARSED_JD: 'set_parsed_jd',
  /**
   * The Input pipeline's analysis and score. They set the current pair AND,
   * when none exists for this run yet, the baseline. Nothing else dispatches
   * these: every later rescore happens inside the reducer.
   */
  SET_GAP_ANALYSIS: 'set_gap_analysis',
  SET_ATS_SCORE: 'set_ats_score',
  /** Payload `{ resume, changesLog, corrections, parsedJD }` -- `parsedJD` is the one the pass was built against. */
  SET_TAILORED_RESUME: 'set_tailored_resume',
  CLEAR_TAILORING: 'clear_tailoring',
  /** One hand edit to one section (or one entry) of tailoredResume. See tailoredEdits.js. */
  UPDATE_TAILORED_SECTION: 'update_tailored_section',
  /** Add one hand-written entry to a list section, at ENTRY_INSERT_AT's position for it. Payload `{ section, value }`. */
  ADD_TAILORED_ENTRY: 'add_tailored_entry',
  /** Delete one entry from a list section. Payload `{ section, index }`. */
  REMOVE_TAILORED_ENTRY: 'remove_tailored_entry',
  /** Rewrite one AI change's wording, from "What the AI changed". Payload `{ changeIndex, text }`. */
  EDIT_AI_CHANGE: 'edit_ai_change',
  /** Autosave one open editor block's unsaved content. Payload `{ section, index, value }`. */
  SET_DRAFT_EDIT: 'set_draft_edit',
  /** Throw one pending draft away. Payload `{ section, index }`. */
  DISCARD_DRAFT_EDIT: 'discard_draft_edit',

  /** A generated cover letter. Payload is the whole slice from coverLetterGenerator. */
  SET_COVER_LETTER: 'set_cover_letter',
  /** A hand edit to the letter body. Payload is the rebuilt slice (grounding re-checked). */
  UPDATE_COVER_LETTER: 'update_cover_letter',
  /** Throw the letter away. No payload. */
  CLEAR_COVER_LETTER: 'clear_cover_letter',

  /** The Match batch's input list. Payload is the whole array, or null. */
  SET_MATCH_POSTINGS: 'set_match_postings',
  /** A finished Match batch. Payload is the whole slice from runMatchBatch. */
  SET_MATCH_RESULTS: 'set_match_results',
  /** Drop one row from the results. Payload `{ id }`. */
  REMOVE_MATCH_RESULT: 'remove_match_result',
  /** Throw the results away, keeping the postings so a re-run needs no re-paste. */
  CLEAR_MATCH_RESULTS: 'clear_match_results',
  /** Throw the whole batch away, postings included. */
  CLEAR_MATCH: 'clear_match',

  SET_SOURCES: 'set_sources',
  SET_SETTINGS: 'set_settings',
  /** Dismiss the header's session notice: a restore failure, or results from another build. No payload. */
  DISMISS_SESSION_NOTICE: 'dismiss_session_notice',

  SET_STATUS: 'set_status',
  SET_STAGE: 'set_stage',
  SET_ERROR: 'set_error',

  /** Append user-approved inferred skills to resume.skills. */
  MERGE_INFERRED_SKILLS: 'merge_inferred_skills',

  /** Clear every pipeline artefact without touching settings. */
  CLEAR_ANALYSIS: 'clear_analysis',
};

/**
 * Category the inference step files its suggestions under. Kept distinct from
 * whatever the resume itself declared, so an approved *inference* is never
 * silently indistinguishable from something the candidate actually wrote.
 */
export const INFERRED_SKILLS_CATEGORY = 'Inferred from experience';

/**
 * `target` with the new skills from `incoming` appended under
 * INFERRED_SKILLS_CATEGORY, or null when every one is already present.
 */
function withInferredSkills(target, incoming) {
  const groups = Array.isArray(target.skills) ? target.skills : [];

  const existing = new Set(
    groups.flatMap((g) => (Array.isArray(g?.skills) ? g.skills : [])).map(normaliseSkill)
  );

  const fresh = [];
  for (const skill of incoming) {
    const k = normaliseSkill(skill);
    if (!k || existing.has(k)) continue;
    existing.add(k);
    fresh.push(skill.trim());
  }
  if (fresh.length === 0) return null;

  const at = groups.findIndex((g) => g?.category === INFERRED_SKILLS_CATEGORY);
  const skills =
    at === -1
      ? [...groups, { category: INFERRED_SKILLS_CATEGORY, skills: fresh }]
      : groups.map((g, i) => (i === at ? { ...g, skills: [...(Array.isArray(g.skills) ? g.skills : []), ...fresh] } : g));

  return { ...target, skills };
}

/**
 * Every action that changes the current resume, and so rescores it. The
 * reducer recomputes inside the same transition rather than in an effect: an
 * effect would commit one render with the new resume and the old score, and
 * write that mismatched pair to storage. gapAnalyzer and atsScorer are pure,
 * synchronous and cheap, so doing it here costs nothing and cannot be skipped
 * by a caller that forgets.
 *
 * Exported so the pipeline scenario test can assert the list is complete.
 */
export const RESCORING_ACTIONS = [
  'SET_TAILORED_RESUME', // a pass lands: current becomes the tailored copy
  'UPDATE_TAILORED_SECTION', // a hand edit to the tailored copy
  'ADD_TAILORED_ENTRY', // a whole entry written by hand: new keywords, new bullets
  'REMOVE_TAILORED_ENTRY', // a whole entry deleted: its keywords leave the resume
  'EDIT_AI_CHANGE', // a hand edit made from the AI change list
  'MERGE_INFERRED_SKILLS', // approved skills appended to either copy
  'CLEAR_TAILORING', // pass discarded: current falls back to `resume`
];

export function appReducer(state, action) {
  const next = reduce(state, action);
  if (next === state) return state;
  return RESCORING_ACTIONS.some((name) => ACTIONS[name] === action.type) ? rescoreCurrentResume(next) : next;
}

function reduce(state, action) {
  switch (action.type) {
    case ACTIONS.RESET:
      return initialState;

    // Another tab saved the session. The payload is already hydrated (and
    // rescored), so this only swaps it in. This tab keeps its own `ui`.
    case ACTIONS.HYDRATE:
      return action.payload && typeof action.payload === 'object' ? { ...action.payload, ui: state.ui } : state;

    case ACTIONS.SET_RESUME_TEXT:
      return { ...state, resumeText: action.payload };
    case ACTIONS.SET_RESUME:
      // The warnings are about this exact parse, so they arrive and go with it.
      return { ...state, resume: action.payload, fidelityWarnings: action.fidelityWarnings ?? null };
    case ACTIONS.SET_JOB_DESCRIPTION:
      return { ...state, jobDescription: action.payload };
    case ACTIONS.SET_PARSED_JD:
      return { ...state, parsedJD: action.payload };
    // The baseline is written only while empty. CLEAR_ANALYSIS empties it at
    // the start of every Input run, so it holds exactly that run's first
    // result and cannot be overwritten later by accident.
    case ACTIONS.SET_GAP_ANALYSIS:
      return { ...state, gapAnalysis: action.payload, originalGapAnalysis: state.originalGapAnalysis ?? action.payload };
    case ACTIONS.SET_ATS_SCORE:
      return { ...state, atsScore: action.payload, originalAtsScore: state.originalAtsScore ?? action.payload };

    // One dispatch for the whole tailoring result. The resume, the log of what
    // changed, and what the merge had to correct are produced together and are
    // only meaningful together -- splitting them across three actions would
    // allow a render between them showing a tailored resume with no changelog.
    case ACTIONS.SET_TAILORED_RESUME: {
      // A tailoring pass is derived from the resume. One that finishes after
      // "Start over" wiped the resume would otherwise land in an empty store,
      // be persisted, and resurface on Export as a resume with no source.
      // Tailor's busy flag is page-local, so the reset cannot see it to wait.
      if (!state.resume) return state;
      const payload = action.payload && typeof action.payload === 'object' ? action.payload : {};
      // The same race with a new Input run instead of a reset: the run
      // replaces resume and parsedJD while an older pass is still in flight,
      // so `state.resume` is non-null again by the time the pass finishes.
      // Without this it would land, be scored against a JD it was never
      // tailored for, and show up on Export. Every run makes a new parsedJD
      // object, so identity says whether this pass belongs to the current one.
      // Identity, not the resume, because an approved skill replaces `resume`
      // mid-pass without making the pass stale.
      if (!state.parsedJD || payload.parsedJD !== state.parsedJD) return state;
      return {
        ...state,
        tailoredResume: payload.resume ?? null,
        changesLog: Array.isArray(payload.changesLog) ? payload.changesLog : [],
        tailorCorrections: Array.isArray(payload.corrections) ? payload.corrections : [],
        // A fresh pass carries no hand edits. Tailor only offers a new pass
        // after a discard, and the discard asks first when edits exist.
        tailorManualEdits: null,
        // A draft is a delta against the text the pass just replaced. Carrying
        // it over would silently overwrite the model's new wording with words
        // typed against the old, so a pending draft dies with the pass it
        // belonged to -- the same rule tailorManualEdits already follows.
        draftEdits: null,
      };
    }

    // Discard a tailoring pass without touching the analysis behind it.
    case ACTIONS.CLEAR_TAILORING:
      return { ...state, tailoredResume: null, changesLog: null, tailorCorrections: null, tailorManualEdits: null, draftEdits: null };

    // One section or one entry, never the whole resume. Invalid and no-op
    // edits return null from applyTailoredEdit and leave state untouched, so
    // they neither write storage nor show up in the edit log. With no
    // tailoring pass there is nothing to edit (the same rule as a pass that
    // lands after "Start over").
    case ACTIONS.UPDATE_TAILORED_SECTION: {
      const { section, index } = action.payload && typeof action.payload === 'object' ? action.payload : {};
      // Saving ends that block's draft whether or not the save changed
      // anything. A no-op save still closes the editor, and a draft left
      // behind would reopen it on the next load claiming to be unsaved work.
      const remaining = dropPendingDraft(state.draftEdits, section, index ?? null);
      const dropped = remaining !== state.draftEdits;
      // Emptied means gone, not an empty array: a spent draft must leave
      // nothing behind in storage to measure or to misread on the next load.
      const draftEdits = dropped ? (remaining.length > 0 ? remaining : null) : state.draftEdits;

      const result = applyTailoredEdit(state.tailoredResume, action.payload);
      if (!result) return dropped ? { ...state, draftEdits } : state;
      return {
        ...state,
        tailoredResume: result.resume,
        tailorManualEdits: recordManualEdit(state.tailorManualEdits, result.edit),
        draftEdits,
      };
    }

    // One new entry added to a list section, at that section's insertion point
    // (ENTRY_INSERT_AT: top for experience and education, end for the other
    // two). Same shape of guard as the edit above: an invalid or entirely blank
    // payload returns null from applyTailoredEntryAdd and leaves state alone.
    //
    // AN INSERT AT THE TOP MOVES EVERY LATER INDEX, exactly as a removal does,
    // and the same two things in this store are addressed by one: `draftEdits`
    // and `tailorManualEdits`. Both are shifted with the list in this same
    // transition -- see reindexRowsAfterInsertion for the drift it prevents.
    // An append moves nothing and that function is a no-op on it, so there is
    // one path here rather than a branch on the section.
    //
    // The add form's own draft is spent by the add, exactly as a block's draft
    // is spent by Save. It is dropped before the shift, and its
    // NEW_ENTRY_INDEX address is not an integer, so the shift would not have
    // touched it either way.
    case ACTIONS.ADD_TAILORED_ENTRY: {
      const { section } = action.payload && typeof action.payload === 'object' ? action.payload : {};
      const remaining = dropPendingDraft(state.draftEdits, section, NEW_ENTRY_INDEX);
      const dropped = remaining !== state.draftEdits;
      const spent = dropped ? (remaining.length > 0 ? remaining : null) : state.draftEdits;

      const result = applyTailoredEntryAdd(state.tailoredResume, action.payload);
      if (!result) return dropped ? { ...state, draftEdits: spent } : state;
      const shifted = reindexRowsAfterInsertion(spent, result.edit.section, result.index);
      const logged = reindexRowsAfterInsertion(state.tailorManualEdits, result.edit.section, result.index);
      return {
        ...state,
        tailoredResume: result.resume,
        // Recorded AFTER the shift, so the new entry's own row lands on the
        // index it actually occupies and cannot collide with the displaced row
        // that used to hold it.
        tailorManualEdits: recordManualEdit(logged, result.edit),
        // Emptied means gone, not an empty array -- the same rule as a save.
        draftEdits: Array.isArray(shifted) && shifted.length === 0 ? null : shifted,
      };
    }

    // One entry deleted from a list section. The page confirms by name first;
    // by the time this runs the decision is made.
    //
    // A REMOVAL DOES MOVE EVERY LATER INDEX, and two things in this store are
    // addressed by one: `draftEdits` and `tailorManualEdits`. Both are moved
    // with the list, which is what stops a pending draft from reattaching to
    // the neighbour that shifted into its old slot -- see the comment on
    // reindexRowsAfterRemoval for the exact failure. Doing it here, in the
    // same transition as the removal, is the same reasoning as rescoring
    // here: a caller cannot forget it, and no render sees the two disagree.
    //
    // Nothing in this store can put the entry back. `state.resume` is
    // untouched, so a discarded pass restores it -- but that is a full fresh
    // pass, which is meant to start over. mergeNonDestructiveResume, the one
    // thing built to restore dropped entries, is reachable only from
    // tailorResumeWithAI with the ORIGINAL parse as its first argument and a
    // brand-new model response as its second; `state.tailoredResume` is never
    // an input to it, so a hand removal is never "corrected" back in.
    case ACTIONS.REMOVE_TAILORED_ENTRY: {
      const result = applyTailoredEntryRemoval(state.tailoredResume, action.payload);
      if (!result) return state;
      const { section } = result.edit;
      const drafts = reindexRowsAfterRemoval(state.draftEdits, section, result.index);
      const logged = reindexRowsAfterRemoval(state.tailorManualEdits, section, result.index);
      return {
        ...state,
        tailoredResume: result.resume,
        tailorManualEdits: recordManualEdit(logged, result.edit),
        // Emptied means gone, not an empty array -- the same rule as a save.
        draftEdits: Array.isArray(drafts) && drafts.length === 0 ? null : drafts,
      };
    }

    // A hand edit made from "What the AI changed". It is committed exactly like
    // a block save (applyChangeEdit goes through applyTailoredEdit) and logged
    // the same way, so Discard names it. The change also keeps the new wording
    // as `edited`, so the list can show it and find it again after a reload.
    // The AI's own `after` is left alone: the list is still the AI's record.
    case ACTIONS.EDIT_AI_CHANGE: {
      const result = applyChangeEdit(state.tailoredResume, state.changesLog, action.payload);
      if (!result) return state;
      return {
        ...state,
        tailoredResume: result.resume,
        tailorManualEdits: recordManualEdit(state.tailorManualEdits, result.edit),
        changesLog: result.changesLog,
      };
    }

    // Autosave. Deliberately absent from RESCORING_ACTIONS: a draft is not yet
    // part of the current resume, so it must not move the score. Only the Save
    // above does that. Requires a tailoring pass -- there is nothing to draft
    // against otherwise -- and an address that names a real editable block, so
    // a malformed dispatch cannot park junk in storage.
    case ACTIONS.SET_DRAFT_EDIT: {
      const { section, index = null, value } = action.payload && typeof action.payload === 'object' ? action.payload : {};
      if (!state.tailoredResume || !isDraftAddress(section, index)) return state;
      const draftEdits = putPendingDraft(state.draftEdits, { section, index, value });
      // Identical to what is already stored: no state change, so no write.
      // This is what stops a repeated autosave tick from hammering storage.
      return draftEdits === state.draftEdits ? state : { ...state, draftEdits };
    }

    case ACTIONS.DISCARD_DRAFT_EDIT: {
      const { section, index = null } = action.payload && typeof action.payload === 'object' ? action.payload : {};
      const remaining = dropPendingDraft(state.draftEdits, section, index);
      if (remaining === state.draftEdits) return state;
      return { ...state, draftEdits: remaining.length > 0 ? remaining : null };
    }

    /**
     * A generated letter, or a hand-edited one. Both carry the whole slice
     * (body, tone, length, grounding, fingerprints) because those parts are
     * only meaningful together -- a body stored without the grounding report
     * that describes it would render as "no warnings" rather than "not checked".
     *
     * Requires a resume, for the same reason SET_TAILORED_RESUME does: a
     * generation that finishes after "Start over" emptied the store would
     * otherwise land in an empty session, be persisted, and come back on reload
     * as a letter with no resume behind it.
     *
     * Deliberately NOT in RESCORING_ACTIONS. A cover letter is not the resume;
     * it changes no keyword the ATS score measures, and rescoring here would
     * recompute an identical score for every keystroke saved.
     */
    case ACTIONS.SET_COVER_LETTER:
    case ACTIONS.UPDATE_COVER_LETTER: {
      if (!state.resume) return state;
      const payload = action.payload && typeof action.payload === 'object' ? action.payload : null;
      if (!payload || typeof payload.body !== 'string') return state;
      return { ...state, coverLetter: payload };
    }

    case ACTIONS.CLEAR_COVER_LETTER:
      return state.coverLetter === null ? state : { ...state, coverLetter: null };

    /**
     * The batch input. Accepts an array or null, and normalises an emptied list
     * to null -- the same "emptied means gone, not an empty array" rule the
     * draft and edit-log slices follow, so storage holds nothing to misread.
     *
     * Deliberately does NOT require a resume. A user can legitimately paste
     * several postings before running step 1, and throwing that work away
     * because the pipeline has not run yet would be the worst kind of tidiness.
     */
    case ACTIONS.SET_MATCH_POSTINGS: {
      const next = Array.isArray(action.payload) && action.payload.length > 0 ? action.payload : null;
      return next === state.matchPostings ? state : { ...state, matchPostings: next };
    }

    /**
     * A finished batch, folded into the one before it so a failed posting never
     * costs the score it already had. Requires a resume, for the same reason
     * SET_TAILORED_RESUME and SET_COVER_LETTER do: a run that finishes after
     * "Start over" emptied the store would otherwise land in an empty session,
     * be persisted, and come back on reload as scores with no resume behind them.
     *
     * Not in RESCORING_ACTIONS. Match reads the current resume and writes
     * nothing back to it, so the pipeline's own score is untouched.
     */
    case ACTIONS.SET_MATCH_RESULTS: {
      if (!state.resume) return state;
      const payload = action.payload;
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) return state;
      return { ...state, matchResults: mergeMatchBatch(state.matchResults, payload, state.matchPostings) };
    }

    /**
     * Drop one row. Addressed by id, never by index -- `matchRunner` generates
     * an id per posting precisely so a removal cannot drift what any other row
     * refers to, which is the class of bug `reindexRowsAfterRemoval` exists for
     * on the Tailor page. With ids there is no index to reindex.
     *
     * The batch's fingerprint and `ranAt` are kept: removing a row does not
     * change when the batch ran or which resume it was scored against, and
     * clearing them would make a still-stale batch look fresh.
     */
    case ACTIONS.REMOVE_MATCH_RESULT: {
      const batch = state.matchResults;
      if (!batch || typeof batch !== 'object' || !Array.isArray(batch.results)) return state;
      const { id } = action.payload && typeof action.payload === 'object' ? action.payload : {};
      const results = removeMatchResult(batch.results, id);
      if (results === batch.results) return state;
      // An emptied batch becomes null rather than a batch with no rows, so the
      // page falls to its normal empty state instead of rendering a header over
      // nothing.
      if (results.length === 0) return { ...state, matchResults: null };
      return {
        ...state,
        matchResults: {
          ...batch,
          results,
          completed: results.filter((r) => r && r.error === null).length,
          failed: results.filter((r) => r && r.error !== null).length,
        },
      };
    }

    /** Results only. The postings stay, so a re-run costs no re-pasting. */
    case ACTIONS.CLEAR_MATCH_RESULTS:
      return state.matchResults === null ? state : { ...state, matchResults: null };

    /** The whole batch. */
    case ACTIONS.CLEAR_MATCH:
      return state.matchResults === null && state.matchPostings === null
        ? state
        : { ...state, matchResults: null, matchPostings: null };

    case ACTIONS.SET_SOURCES:
      return { ...state, sources: { ...state.sources, ...action.payload } };
    case ACTIONS.SET_SETTINGS:
      return { ...state, settings: { ...state.settings, ...action.payload } };

    // Remembered per stamp: dismissing the notice for results made by build 1
    // does not silence a later notice about build 2.
    case ACTIONS.DISMISS_SESSION_NOTICE:
      return {
        ...state,
        provenance: { ...state.provenance, noticeDismissedFor: state.provenance?.builtWith ?? null },
        ui: { ...state.ui, restoreIssue: null },
      };

    case ACTIONS.SET_STATUS:
      return { ...state, ui: { ...state.ui, status: action.payload } };
    case ACTIONS.SET_STAGE:
      return { ...state, ui: { ...state.ui, stage: action.payload } };

    // An error always ends the run, so status and stage move with it rather
    // than leaving a stale spinner behind for a caller to remember to clear.
    case ACTIONS.SET_ERROR:
      return {
        ...state,
        ui: {
          ...state.ui,
          error: action.payload,
          status: action.payload ? 'error' : state.ui.status,
          stage: action.payload ? null : state.ui.stage,
        },
      };

    // Appends only. It never rewrites an existing category's list, never
    // touches any other part of the resume, and de-duplicates against every
    // skill already present so an approval cannot create a double entry.
    //
    // A tailoring pass that already exists gets the same append. Export prefers
    // `tailoredResume`, so writing to `resume` alone left an approved skill
    // invisible there until Tailor was re-run. Appending is what a re-run would
    // produce anyway: mergeNonDestructiveResume unions skills, so every skill in
    // `resume` ends up in the tailored copy. Clearing the pass instead would
    // throw away a paid, already-reviewed rewrite to add one skill. Each copy is
    // de-duplicated against itself, since the tailored one may hold skills the
    // model added that the original lacks.
    case ACTIONS.MERGE_INFERRED_SKILLS: {
      const incoming = Array.isArray(action.payload) ? action.payload.filter((s) => typeof s === 'string' && s.trim()) : [];
      if (incoming.length === 0) return state;

      const resume = withInferredSkills(state.resume && typeof state.resume === 'object' ? state.resume : {}, incoming);
      const tailoredResume =
        state.tailoredResume && typeof state.tailoredResume === 'object' && !Array.isArray(state.tailoredResume)
          ? withInferredSkills(state.tailoredResume, incoming)
          : null;
      if (!resume && !tailoredResume) return state;

      return {
        ...state,
        resume: resume ?? state.resume,
        tailoredResume: tailoredResume ?? state.tailoredResume,
      };
    }

    case ACTIONS.CLEAR_ANALYSIS:
      return {
        ...state,
        resume: null,
        fidelityWarnings: null,
        parsedJD: null,
        gapAnalysis: null,
        atsScore: null,
        originalGapAnalysis: null,
        originalAtsScore: null,
        // Tailoring is derived from the analysis; leaving it behind would show
        // a tailored resume built from artefacts that no longer exist.
        tailoredResume: null,
        changesLog: null,
        tailorCorrections: null,
        tailorManualEdits: null,
        draftEdits: null,
        // The letter is derived from the resume and the posting. A new Input run
        // replaces both, so keeping it would show a letter written about a job
        // the session no longer has. This is the one path that discards a letter
        // without asking, and it is the same rule tailoring already follows:
        // the user explicitly started a new run.
        coverLetter: null,
        // The RESULTS are derived from the resume, so a new Input run
        // invalidates them the same way it invalidates tailoring. The POSTINGS
        // are not: they are pasted job descriptions the user still has, and
        // re-uploading a resume is no reason to make them paste eight postings
        // again. So the batch input survives an Input run and its scores do not.
        matchResults: null,
        // Every artefact above is about to be produced again by THIS build, so
        // the session's stamp moves with them and any drift notice goes away.
        provenance: freshProvenance(),
        ui: { ...state.ui, status: 'idle', stage: null, error: null },
      };

    default:
      return state;
  }
}

const AppContext = createContext(null);

/**
 * Lazy initialiser: hydrate from the stored session before the first render.
 *
 * It has to happen here, not in an effect. Pages seed their local form state
 * from the store once, on mount (InputPage's textareas do exactly this), so a
 * store that fills in one render later would leave them empty.
 *
 * `ui` always starts from `initialState` -- see sessionPersistence.js.
 *
 * The current score is recomputed on the way in. With this build's scorer
 * and an unchanged resume that is a no-op, and the stored objects are kept.
 * It matters in two cases:
 * - A session saved before scores tracked the current resume holds the
 *   original score as its "current" one, even when a tailored resume exists.
 *   loadSession adopts that as the baseline, and this rescores the tailored copy.
 * - Build drift: a current score computed by an older scorer is replaced.
 *   The baseline is not rescored. It records what the Input run found.
 *
 * `recoverBaseline` then runs, in that order: it only acts on a session that
 * reached here with a score and no baseline, which is the state the rescore
 * above can itself create out of a save taken mid-run. See currentResume.js.
 */
export function hydrate(base, load = loadSession) {
  const { state: restored, reason } = load();
  if (!restored) {
    // A session that existed but could not be used is said out loud, not
    // silently replaced by an empty store. 'missing' is a first visit and
    // 'unavailable' is blocked storage, which the save status already reports.
    const issue = reason === 'incompatible' || reason === 'corrupt' ? reason : null;
    return issue ? { ...base, ui: { ...base.ui, restoreIssue: issue } } : base;
  }
  return recoverBaseline(
    rescoreCurrentResume({
      ...base,
      ...restored,
      sources: { ...base.sources, ...(restored.sources ?? {}) },
      settings: { ...base.settings, ...(restored.settings ?? {}) },
      // Never defaulted to this build: a session with no stamp was saved
      // before stamps existed, so its artefacts are older than any build.
      provenance: {
        builtWith: typeof restored.provenance?.builtWith === 'string' ? restored.provenance.builtWith : UNVERSIONED,
        noticeDismissedFor: restored.provenance?.noticeDismissedFor ?? null,
      },
      ui: base.ui,
    }),
  );
}

export function AppProvider({ children }) {
  const [state, dispatch] = useReducer(appReducer, initialState, hydrate);

  // Two tabs share one stored session. Without this, a tab holding an older
  // copy overwrote the other tab's newer work on its next save. Now each tab
  // takes the other's saves as they happen. A tab with an Input run in flight
  // ignores them: that run has already cleared the analysis and will replace it.
  const hydratedFrom = useRef(null);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);
  // Bumped on every reset, this tab's or another's, and used as the routed
  // page's key in App.jsx: see the comment there.
  const [resetCount, setResetCount] = useState(0);
  useEffect(() => {
    const sessionKey = storageKey(SESSION_STORAGE_NAME);
    const resetKey = storageKey(RESET_SIGNAL_NAME);
    const onStorage = (event) => {
      if (latest.current.ui.status === 'running') return;
      // Another tab pressed Start over, or storage was cleared (key null).
      if (event.key === null || event.key === resetKey) {
        dispatch({ type: ACTIONS.RESET });
        setResetCount((n) => n + 1);
        return;
      }
      // A removed session is a failed write in that tab, not a reset: keep ours.
      if (event.key !== sessionKey || event.newValue === null) return;
      const next = hydrate(initialState);
      // The same JD keeps its object. A Tailor pass in flight is matched to
      // its run by parsedJD identity, and a fresh copy from JSON would make
      // the reducer drop it.
      const current = latest.current.parsedJD;
      if (current && next.parsedJD && fingerprint(current) === fingerprint(next.parsedJD)) next.parsedJD = current;
      hydratedFrom.current = next;
      dispatch({ type: ACTIONS.HYDRATE, payload: next });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const {
    resumeText,
    resume,
    fidelityWarnings,
    jobDescription,
    parsedJD,
    gapAnalysis,
    atsScore,
    originalGapAnalysis,
    originalAtsScore,
    tailoredResume,
    changesLog,
    tailorCorrections,
    tailorManualEdits,
    draftEdits,
    coverLetter,
    matchPostings,
    matchResults,
    sources,
    settings,
    provenance,
  } = state;

  // Persist after every change to the pipeline slice -- each completed stage,
  // a tailoring result, a hand edit, an autosaved draft, merged skills, a
  // reset. Drafts ride this same write rather than a second storage
  // mechanism; the debounce lives in the editor, so one write per pause in
  // typing reaches here, not one per keystroke. `ui` is
  // deliberately not a dependency, so stage ticks and spinners never trigger a
  // write. A rescore happens inside the same reducer transition as the change
  // that caused it, so the resume and its score are always written together.
  useEffect(() => {
    const slice = {
      resumeText,
      resume,
      fidelityWarnings,
      jobDescription,
      parsedJD,
      gapAnalysis,
      atsScore,
      originalGapAnalysis,
      originalAtsScore,
      tailoredResume,
      changesLog,
      tailorCorrections,
      tailorManualEdits,
      draftEdits,
      coverLetter,
      matchPostings,
      matchResults,
      sources,
      settings,
      provenance,
    };
    const fromOtherTab = hydratedFrom.current;
    hydratedFrom.current = null;
    // This is exactly what another tab just saved. Writing it back would
    // change savedAt, wake that tab, and the two would bounce writes forever.
    if (fromOtherTab && PERSISTED_FIELD_NAMES.every((field) => slice[field] === fromOtherTab[field])) return;
    saveSession(slice);
  }, [resumeText, resume, fidelityWarnings, jobDescription, parsedJD, gapAnalysis, atsScore, originalGapAnalysis, originalAtsScore, tailoredResume, changesLog, tailorCorrections, tailorManualEdits, draftEdits, coverLetter, matchPostings, matchResults, sources, settings, provenance]);

  // Dev-only handle for the __manual__ runners, which have to compare the live
  // store against storage across a reload, and to stand in for an action the
  // page would otherwise only reach through a paid AI call. Stripped from
  // production builds by the import.meta.env.DEV check -- assert 0 occurrences
  // in dist/ if you touch this.
  useEffect(() => {
    if (import.meta.env.DEV) window.a2resumeDev = { getState: () => state, dispatch };
  }, [state, dispatch]);

  /** "Start over": delete the stored session, then empty the store. API keys are untouched. */
  const resetSession = useCallback(() => {
    clearSession();
    announceReset();
    dispatch({ type: ACTIONS.RESET });
    setResetCount((n) => n + 1);
  }, []);

  const value = useMemo(() => ({ state, dispatch, resetSession, resetCount }), [state, resetSession, resetCount]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (context === null) {
    throw new Error('useApp must be used inside an <AppProvider>');
  }
  return context;
}
