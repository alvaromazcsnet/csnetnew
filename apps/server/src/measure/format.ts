import type { Definition } from './engine.js';

/** A made-up example instrument. Used as demo data and to show the format; not a real or licensed questionnaire. */
export const exampleInstrument: Definition = {
  schema: 'csnet-measure/1',
  id: 'weekly-wellbeing-check',
  name: 'Weekly wellbeing check (example)',
  short: 'WWC',
  version: '1',
  respondent: 'self',
  recall: 'the past week',
  instructions: 'Thinking about the past week, choose the answer that fits best.',
  licence: { status: 'own', holder: '', note: 'Made-up example for testing.' },
  header: [{ id: 'date', label: 'Date', type: 'date' }],
  scales: {
    often: {
      name: 'How often',
      options: [
        { value: 0, label: 'Not at all' },
        { value: 1, label: 'Some days' },
        { value: 2, label: 'Most days' },
        { value: 3, label: 'Every day' },
      ],
    },
  },
  sections: [
    {
      id: 'sec1',
      title: 'How things have been',
      scale: 'often',
      items: [
        { id: 'q1', n: '1', text: 'I felt calm and relaxed', type: 'scale', reverse: true },
        { id: 'q2', n: '2', text: 'I had trouble sleeping', type: 'scale' },
        { id: 'q3', n: '3', text: 'I felt alone', type: 'scale' },
        { id: 'q4', n: '4', text: 'I felt unsafe at home', type: 'scale', alert: { min: 2, message: 'Check safety with the client today', level: 'critical' } },
      ],
    },
    {
      id: 'sec2',
      title: 'Anything else',
      items: [{ id: 'q5', n: '5', text: 'Is there anything you would like us to know?', type: 'text' }],
    },
  ],
  scoring: {
    showToRespondent: false,
    scores: [
      {
        id: 'total',
        label: 'Wellbeing concerns',
        items: ['q1', 'q2', 'q3', 'q4'],
        method: 'sum',
        minAnswered: 3,
        prorate: true,
        decimals: 0,
        direction: 'higher-worse',
        bands: [
          { upTo: 4, label: 'Typical range', level: 'ok' },
          { upTo: 8, label: 'Watch', level: 'watch' },
          { upTo: null, label: 'High', level: 'serious' },
        ],
      },
    ],
  },
};

/** The format, explained for an AI assistant that's turning a document into an instrument. */
export const formatGuide = `CSnet measurement instruments use the JSON format "csnet-measure/1".

Top level:
- schema: always "csnet-measure/1"
- id: short id, letters, numbers, dashes (becomes the CSnet key), name, short (abbreviation), version (the instrument's own version, e.g. "2")
- respondent: "self", "parent", "worker" or similar; recall: the time period asked about, e.g. "the past month"
- instructions: text shown at the top
- licence: { status: "public-domain" | "permission" | "licensed" | "own", holder, note }. Use "licensed" for commercial questionnaires (the organisation must hold a licence to use them electronically).
- header: fields recorded once per completion, e.g. [{ "id": "date", "label": "Date", "type": "date" }]
- scales: reusable answer scales by key: { "freq": { "name": "How often", "options": [{ "value": 0, "label": "Never" }, ...] } }. Each option in a scale must have a different value.
- sections: [{ id, title, instructions, scale (default scale key for its items), newPage (true to start a new page), items: [...] }]
- scoring: { showToRespondent: false, scores: [...] }

Items (questions and blocks):
- id (unique across the instrument, e.g. "q1"), n (the printed number, e.g. "1" or "3a"), text
- type: "scale" (rated and scored; uses the section's scale, or "scale", or its own "options"), "checkboxes", "yesno", "choice" (pick one; give "options"), "number", "date", "text", "info" (instructions only), "break" (page break)
- reverse: true when the scale runs the other way for this question (scored as min + max - answer)
- required, help (hint text)
- alert: flag an answer for same-day follow-up: { "min": 2 } or { "values": ["yes"] }, plus "message" and "level" ("critical", "serious" or "watch")

Scores:
- { id, label, items: [question ids], method: "sum" | "mean" | "count" (count needs "countValues"), minAnswered (fewest answers needed; default all), prorate (scale a sum up when some answers are missing), multiplier, decimals, direction ("higher-worse" or "higher-better") }
- A total made of other scores: use "from": [score ids] instead of "items".
- bands: ranges for the result, lowest first: [{ "upTo": 10, "label": "Typical range", "level": "ok" }, { "upTo": null, "label": "High", "level": "serious" }]. Levels: ok, watch, serious, critical.

Copy questions word for word from the source. Only include scoring rules and cut-off bands the source document states; never invent them. If the source is a licensed questionnaire, set licence.status to "licensed".`;
