/** Built-in sample tabular recipe (no network). Used for troubleshooting. */
export const SAMPLE_RECIPE_PAYLOAD = {
  version: 1,
  locale: "en",
  recipe: {
    title: "Skillet Eggs with Toast",
    sourceUrl: "https://example.test/skillet-eggs",
    servings: "2",
    notes: "Built-in sample used to check the extension without calling an LLM.",
  },
  graph: {
    nodes: [
      {
        id: "prep_heat",
        kind: "prep",
        label: "Preheat skillet over medium heat",
        orderHint: -1,
      },
      { id: "step_1", kind: "step", label: "Warm oil", orderHint: 0 },
      { id: "step_2", kind: "step", label: "Cook eggs, ~3 min", orderHint: 1 },
      { id: "step_3", kind: "step", label: "Toast and plate", orderHint: 2 },
      {
        id: "ing_oil",
        kind: "ingredient",
        label: "olive oil",
        totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
        orderHint: 0,
      },
      {
        id: "ing_eggs",
        kind: "ingredient",
        label: "eggs",
        totalAmount: { value: 4, unit: "count", display: "4" },
        orderHint: 1,
      },
      {
        id: "ing_bread",
        kind: "ingredient",
        label: "bread",
        totalAmount: { value: 2, unit: "slice", display: "2 slices" },
        orderHint: 2,
      },
    ],
    edges: [
      {
        from: "ing_oil",
        to: "step_1",
        kind: "used_in",
        amount: { value: 1, unit: "tbsp", display: "1 tbsp of 2 tbsp" },
      },
      {
        from: "ing_oil",
        to: "step_2",
        kind: "used_in",
        amount: { value: 1, unit: "tbsp", display: "1 tbsp of 2 tbsp" },
      },
      {
        from: "ing_eggs",
        to: "step_2",
        kind: "used_in",
        amount: { value: 4, unit: "count", display: "" },
      },
      {
        from: "ing_bread",
        to: "step_3",
        kind: "used_in",
        amount: { value: 2, unit: "slice", display: "" },
      },
    ],
  },
  table: {
    columns: [
      { id: "step_1", label: "Warm oil", index: 0, tools: [{ name: "skillet" }] },
      { id: "step_2", label: "Cook eggs, ~3 min", index: 1, tools: [{ name: "skillet" }] },
      { id: "step_3", label: "Toast and plate", index: 2 },
    ],
    rows: [
      {
        id: "prep_heat",
        kind: "prep",
        label: "Preheat skillet over medium heat",
        cells: [],
      },
      {
        id: "ing_oil",
        kind: "ingredient",
        label: "olive oil",
        totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
        cells: [
          {
            columnId: "step_1",
            display: "1 tbsp of 2 tbsp",
            amount: { value: 1, unit: "tbsp", display: "1 tbsp of 2 tbsp" },
          },
          {
            columnId: "step_2",
            display: "1 tbsp of 2 tbsp",
            amount: { value: 1, unit: "tbsp", display: "1 tbsp of 2 tbsp" },
          },
        ],
      },
      {
        id: "ing_eggs",
        kind: "ingredient",
        label: "eggs",
        totalAmount: { value: 4, unit: "count", display: "4" },
        cells: [
          {
            columnId: "step_2",
            display: "",
            amount: { value: 4, unit: "count", display: "" },
          },
        ],
      },
      {
        id: "ing_bread",
        kind: "ingredient",
        label: "bread",
        totalAmount: { value: 2, unit: "slice", display: "2 slices" },
        cells: [
          {
            columnId: "step_3",
            display: "",
            amount: { value: 2, unit: "slice", display: "" },
          },
        ],
      },
    ],
  },
};
