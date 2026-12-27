# A2Resume

**Tailor your resume to a job, in your browser, with your own AI key.**

**Live app: [a2resume.vercel.app](https://a2resume.vercel.app/)**

Give A2Resume your resume and a job posting. It scores how well they match, shows which keywords
you are missing, rewrites your resume for the role, and exports a PDF that applicant tracking
systems (ATS) can read. It can also write a cover letter and rank several jobs against your resume.

There is no account and no server. Your resume goes only to the AI provider you choose.

![The A2Resume home page, with the four steps in the header](docs/screenshots/home.webp)

<sub>The person, companies and AI replies in these screenshots are made up.</sub>

## Contents

- [Quick start](#quick-start)
- [The four steps](#the-four-steps): [Input](#1-input), [Analyze](#2-analyze), [Tailor](#3-tailor), [Export](#4-export)
- [Tools](#tools): [Match](#match), [Cover Letter](#cover-letter), [Designer](#designer)
- [API keys and providers](#api-keys-and-providers)
- [Privacy](#privacy)
- [Known limits](#known-limits)
- [Development](#development)

## Quick start

Use the [live app](https://a2resume.vercel.app/), or run it yourself with Node 22.13 or newer:

```bash
git clone https://github.com/aliflab/A2Resume.git
cd A2Resume
npm install
npm run dev
```

Then open **Settings** and add an API key for one provider.

| Needs a key | Works without one |
| --- | --- |
| Reading your resume and the job posting | Scoring and rescoring |
| Tailoring | Editing by hand |
| Cover letters | Designer |
| Match | PDF and text export |

You need a key for the first run, because every later step works from the resume it reads.

## The four steps

### 1. Input

Upload your resume as a PDF or paste the text. Then paste the job description, or fetch it from its
URL. Text taken from a PDF stays visible, so you can fix it before the AI reads it.

![The Input page, with a resume on the left and a job description on the right](docs/screenshots/input.webp)

While it runs, you see each step and which ones use the AI. You can cancel at any time.

![Progress list: reading the resume is done, reading the job description is in progress](docs/screenshots/progress.webp)

### 2. Analyze

You get a score out of 100, built from six criteria. Each one explains how it is measured. The score
is calculated in your browser, not by the AI, so the same input always gives the same score.

![The Analyze page, showing a score of 72.2 out of 100 and the start of the breakdown](docs/screenshots/analyze.webp)

Keywords from the posting are sorted into three groups:

- **Matched:** your resume says it as written.
- **Partial:** you said the same thing another way, such as "K8s" for "Kubernetes".
- **Missing:** it is not in your resume.

![Keyword coverage, in matched, partial and missing columns](docs/screenshots/keywords.webp)

If your resume has no skills section, the app can suggest skills based on the work you describe. Each
suggestion quotes the line it came from, and nothing is added until you approve it.

![Suggested skills, each with the quoted resume line and Approve and Reject buttons](docs/screenshots/skills.webp)

### 3. Tailor

The AI rewrites your resume toward the posting. Then you can edit any part, add or remove entries,
and watch the score change as you save.

![The Tailor page, with the editable resume on the left and a score gain of 16.6 points on the right](docs/screenshots/tailor.webp)

Every change the AI reports is listed next to the original, with its reason. You can edit it there.

![Two AI changes, each showing the text before and after](docs/screenshots/changes.webp)

Some rules are enforced in code, so they do not depend on the AI following instructions:

- Your name, contact details, employers, dates and links are kept.
- Jobs, projects, education and skills the AI drops are put back.

The AI is also told never to invent a number, but code does not check that. **Read the changes before
you send the resume.**

### 4. Export

Pick one of four templates: Classic, Technical, Formal or Modern. All of them use one column, plain
headings and real text, so an ATS can read them. Download a PDF or a `.txt` file, or copy the text
into an application form.

![The Export page, with the template picker and a live PDF preview](docs/screenshots/export.webp)

## Tools

### Match

Score your resume against up to ten postings and see them ranked. Each posting costs one AI call on
your key, and the page tells you that before you run it.

![The Match page, ranking three jobs by score with their top missing keywords](docs/screenshots/match.webp)

### Cover Letter

Choose a tone and a length, then edit the result. The app warns you if the letter names a tool,
company or skill that your resume does not mention. Export it as a PDF or plain text.

![A generated cover letter, open for editing](docs/screenshots/cover-letter.webp)

### Designer

Set the colour and font of your PDF on top of any template. You can use any colour, and import your
own fonts. A font is accepted only if text written in it can be read back from a PDF correctly.

![The Designer page, with the Modern template in burgundy](docs/screenshots/designer.webp)

## API keys and providers

A2Resume works with **Claude, OpenAI, Google Gemini, DeepSeek and Kimi**. You pay your provider
directly for what you use. Add a key in **Settings** and test it there.

![The Settings page, with one provider configured and its key hidden](docs/screenshots/settings.webp)

If one of a provider's models is busy or unavailable, the app tries that provider's next model. It
never switches to another provider by itself.

## Privacy

- **No server, accounts or tracking.** The app is static files.
- **Your work stays in this browser.** It is saved in `localStorage` and is still there after a
  reload. **Start over** deletes it and keeps your API keys.
- **Your resume goes only to the AI provider you choose**, straight from your browser.
- **Fetching a posting by URL uses public proxies.** They see the posting's address, never your
  resume. Paste the text to avoid them.
- **Saved keys are never shown again.** They are stored unencrypted in this browser, so anyone who
  can use your browser profile can use them.

The app has system, light, dim and dark themes. The PDF stays white in all of them.

![The Analyze page in the dark theme, comparing the score before and after tailoring](docs/screenshots/analyze-dark.webp)

## Known limits

- **The score is an estimate.** Real applicant tracking systems all work differently, so a
  high score does not guarantee anything.
- **Some job boards block fetching.** LinkedIn, Indeed and Glassdoor do. Pasting always works.
- **Scanned PDFs have no text to read.** Paste the text instead. Some Chinese, Japanese and Korean
  PDFs also come out garbled.
- **The built-in PDF fonts cover Western European characters only.** Export names any character it
  cannot draw. Importing a font that has those characters fixes it.

## Development

Built with React 19, Vite, React Router, react-pdf and PDF.js.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run build` | Build into `dist/` |
| `npm run preview` | Serve the build |
| `npm test` | Run the offline tests. No key or network needed |
| `npm run lint` | Run oxlint |

```
src/
  pages/          One component per page
  components/     Shared UI, the Tailor editor and the PDF templates
  context/        The app's single store
  services/       AI calls, parsing, scoring, tailoring, export and saving
    __manual__/   Tests
  utils/          Synonyms, action verbs, accuracy checks and error text
```

- **Tests:** `npm test` runs the suites that work without a browser. The `live...` functions in
  `src/services/__manual__/` run from the browser console and change the loaded session, so use test
  data.
- **Adding a provider:** add its entry in `src/services/aiService.js` and its id in
  `src/services/apiKeyService.js`.
- **Deploying:** any static host works if unknown paths fall back to `index.html`. `vercel.json` does
  this for Vercel, and runs the tests before each build.

## License

[MIT](LICENSE)
