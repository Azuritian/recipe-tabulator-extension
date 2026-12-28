import { applyI18n, t } from "../lib/i18n.js";
import {
  deleteSavedRecipe,
  getSavedRecipe,
  getSavedRecipesQuota,
  listSavedRecipes,
} from "../lib/recipes/saved.js";
import { mountRecipeTable } from "../lib/table/render.js";
import { getSettings } from "../lib/storage.js";

applyI18n();
document.title = chrome.i18n.getMessage("dashboardTitle") || "Recipe Tabulator";

const emptyEl = /** @type {HTMLElement} */ (document.getElementById("library-empty"));
const listEl = /** @type {HTMLElement} */ (document.getElementById("library-list"));
const detailEl = /** @type {HTMLElement} */ (document.getElementById("library-detail"));
const detailTitleEl = /** @type {HTMLElement} */ (document.getElementById("detail-title"));
const detailMetaEl = /** @type {HTMLElement} */ (document.getElementById("detail-meta"));
const detailTableRoot = /** @type {HTMLElement} */ (document.getElementById("detail-table-root"));
const quotaEl = /** @type {HTMLElement} */ (document.getElementById("quota-warning"));
const backBtn = /** @type {HTMLButtonElement} */ (document.getElementById("back-to-list"));
const deleteBtn = /** @type {HTMLButtonElement} */ (document.getElementById("delete-recipe"));
const editBtn = /** @type {HTMLButtonElement} */ (document.getElementById("edit-recipe"));
const changedEl = document.getElementById("detail-changed");

/** @type {string | null} */
let openId = null;
/** @type {number | null} */
let seenSavedAt = null;
/** @type {string | null} */
let seenForId = null;

function showList() {
  openId = null;
  detailEl.hidden = true;
  detailTableRoot.innerHTML = "";
  const params = new URLSearchParams(location.search);
  if (params.has("id")) {
    params.delete("id");
    const next = params.toString();
    history.replaceState(null, "", next ? `?${next}` : location.pathname);
  }
}

/**
 * @param {import('../lib/recipes/saved.js').SavedRecipe} recipe
 */
function formatMeta(recipe) {
  const when = new Date(recipe.savedAt).toLocaleString();
  if (recipe.sourceUrl) return t("dashboardRecipeMeta", [when, recipe.sourceUrl]);
  return t("dashboardRecipeMetaNoUrl", when);
}

async function paintQuota() {
  try {
    const quota = await getSavedRecipesQuota();
    if (!quota.warn) {
      quotaEl.hidden = true;
      quotaEl.textContent = "";
      return;
    }
    const pct = Math.round(quota.ratio * 100);
    quotaEl.hidden = false;
    quotaEl.dataset.kind = "info";
    quotaEl.textContent = t("dashboardQuotaWarning", String(pct));
  } catch {
    quotaEl.hidden = true;
  }
}

async function paintLibrary() {
  await paintQuota();
  const recipes = await listSavedRecipes();

  if (openId) {
    const recipe = recipes.find((r) => r.id === openId) || (await getSavedRecipe(openId));
    if (!recipe) {
      openId = null;
    } else {
      emptyEl.hidden = true;
      listEl.hidden = true;
      detailEl.hidden = false;
      if (seenForId !== recipe.id) {
        seenSavedAt = null;
        seenForId = recipe.id;
      }
      detailTitleEl.textContent = recipe.name;
      detailMetaEl.textContent = formatMeta(recipe);
      if (changedEl) {
        const changed = seenSavedAt !== null && seenSavedAt !== recipe.savedAt;
        changedEl.hidden = !changed;
        changedEl.textContent = changed ? t("editUpdated") : "";
      }
      seenSavedAt = recipe.savedAt;
      if (recipe.payload?.table) {
        const settings = await getSettings();
        mountRecipeTable(recipe.payload.table, detailTableRoot, {
          caption: recipe.name,
          showToolsInSteps: settings.showToolsInSteps,
          notes:
            recipe.payload.recipe && typeof recipe.payload.recipe.notes === "string"
              ? recipe.payload.recipe.notes
              : "",
        });
      } else {
        detailTableRoot.innerHTML = "";
      }
      return;
    }
  }

  detailEl.hidden = true;
  listEl.replaceChildren();

  if (recipes.length === 0) {
    emptyEl.hidden = false;
    listEl.hidden = true;
    return;
  }

  emptyEl.hidden = true;
  listEl.hidden = false;

  for (const recipe of recipes) {
    const row = document.createElement("div");
    row.className = "library-item";

    const main = document.createElement("button");
    main.type = "button";
    main.className = "library-item-open";
    const title = document.createElement("strong");
    title.textContent = recipe.name;
    const meta = document.createElement("span");
    meta.className = "field-hint";
    meta.textContent = recipe.needsReview
      ? `${formatMeta(recipe)} · ${t("llmNeedsReviewChip")}`
      : formatMeta(recipe);
    main.append(title, meta);
    main.addEventListener("click", () => {
      openId = recipe.id;
      const url = new URL(location.href);
      url.searchParams.set("id", recipe.id);
      history.pushState({ id: recipe.id }, "", url);
      void paintLibrary();
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = t("dashboardDelete");
    remove.addEventListener("click", async () => {
      if (!window.confirm(t("dashboardDeleteConfirm", recipe.name))) return;
      await deleteSavedRecipe(recipe.id);
      if (openId === recipe.id) openId = null;
      await paintLibrary();
    });

    row.append(main, remove);
    listEl.append(row);
  }
}

backBtn.addEventListener("click", () => {
  seenSavedAt = null;
  showList();
  void paintLibrary();
});

editBtn?.addEventListener("click", () => {
  if (!openId) return;
  location.href = `../edit/edit.html?id=${encodeURIComponent(openId)}`;
});

deleteBtn.addEventListener("click", async () => {
  if (!openId) return;
  const recipe = await getSavedRecipe(openId);
  if (!recipe) return;
  if (!window.confirm(t("dashboardDeleteConfirm", recipe.name))) return;
  await deleteSavedRecipe(openId);
  showList();
  await paintLibrary();
});

window.addEventListener("popstate", () => {
  const id = new URLSearchParams(location.search).get("id");
  openId = id;
  void paintLibrary();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (!changes.rtSavedRecipes) return;
  void paintLibrary();
});

openId = new URLSearchParams(location.search).get("id");
void paintLibrary();
