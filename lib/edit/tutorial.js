/**
 * Edit-page tutorial. The page stores only the string "done".
 * Anything else, including a missing key, means the tutorial shows again.
 */

export const TUTORIAL_STORAGE_KEY = "rtEditTutorial";

/** @typedef {{ id: string, target: string, title: string, body: string }} TutorialStep */

/** @type {readonly TutorialStep[]} */
export const TUTORIAL_STEPS = Object.freeze([
  {
    id: "edit",
    target: "recipe-title",
    title: "Edit any text",
    body: "Change the title, an ingredient, a step, or a note by clicking it where it sits. A unit is a menu. Step numbers change only when you drag a step.",
  },
  {
    id: "add",
    target: "add-menu",
    title: "Add a row or a step",
    body: "Hover a row or column edge for +. Inside a step, + adds a time, temperature, tool, note, or partial amount.",
  },
  {
    id: "delete",
    target: "delete-selection",
    title: "Delete and undo",
    body: "Select something and press Delete, or use the Delete button. Undo puts it back. Deleting a step that still has amounts asks first.",
  },
  {
    id: "drag",
    target: "step-grid",
    title: "Drag",
    body: "Drag an ingredient onto a step to use it there. Drag a step onto another step to copy its ingredients. Drop a step between steps to reorder. Dragging never merges.",
  },
  {
    id: "warnings",
    target: "edit-warnings",
    title: "Warnings",
    body: "Amounts that do not add up, blank names, and unused ingredients show here. A table that passes can be saved, and it no longer needs a look.",
  },
]);

/**
 * @param {unknown} stored
 * @returns {boolean}
 */
export function tutorialShouldShow(stored) {
  return stored !== "done";
}

/**
 * @param {unknown} stored
 * @param {'next' | 'previous' | 'finish' | 'skip' | 'show'} action
 * @param {number} stepIndex
 * @returns {{ stored: "done" | "", stepIndex: number, open: boolean }}
 */
export function advanceTutorial(stored, action, stepIndex) {
  const last = TUTORIAL_STEPS.length - 1;
  const index = Math.max(0, Math.min(last, stepIndex));
  if (action === "finish" || action === "skip") {
    return { stored: "done", stepIndex: index, open: false };
  }
  if (action === "show") {
    return { stored: stored === "done" ? "done" : "", stepIndex: 0, open: true };
  }
  if (action === "previous") {
    return { stored: stored === "done" ? "done" : "", stepIndex: Math.max(0, index - 1), open: true };
  }
  if (action === "next") {
    if (index >= last) {
      return { stored: stored === "done" ? "done" : "", stepIndex: index, open: true };
    }
    return { stored: stored === "done" ? "done" : "", stepIndex: index + 1, open: true };
  }
  const unreachable = action;
  throw new Error(`unexpected tutorial action ${unreachable}`);
}
