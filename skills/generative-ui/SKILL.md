---
name: generative-ui
description: Render interactive answers in Hermes WebUI.
version: 1.0.2
metadata:
  hermes:
    tags: [webui, visualization, html, svg]
    category: web-development
---

# Generative UI

Use this skill when an interactive visual would make an answer clearer in a Hermes WebUI installation with the Generative UI extension. Keep prose and ordinary answers in Markdown. When the rendering surface is unknown, prefer Markdown or follow the user's explicit request for `ui-html`.

## When to use it

- Use HTML cards or tables for a short dashboard, comparison, or status summary.
- Use SVG for charts, flow diagrams, and algorithm walkthroughs. Add simple controls to reveal details or change a parameter when that helps the reader.
- Use Markdown for ordinary chat, short explanations, and cases where interaction adds little. Use the usual language fence when the user asks for source code itself.

## Output

Put each self-contained HTML fragment in a top-level fenced code block with exactly the language `ui-html`. Put the opening and closing fences on their own lines. Use a longer backtick fence if the fragment contains a fence on its own line. Keep any Markdown summary outside the block.

````markdown
Here is the weekly breakdown. Select a bar for its value.

```ui-html
<section>
  <h2>Weekly breakdown</h2>
  <button type="button" id="detail-button">Show Monday</button>
  <output id="detail" aria-live="polite"></output>
</section>
<style>
  section { padding: .8rem; color: var(--ui-foreground); }
</style>
<script>
  (() => {
    const button = document.getElementById('detail-button');
    const detail = document.getElementById('detail');
    button.addEventListener('click', () => {
      detail.textContent = 'Monday: 18';
    });
  })();
</script>
```
````

Include the relevant data directly and label the units. Use inline CSS, plain browser JavaScript, and inline SVG. Use responsive widths, a viewBox for SVG, semantic controls and visible focus. Use `--ui-background` and `--ui-foreground` for colors that follow the WebUI theme.

Let the widget sit directly in the chat. Default to a transparent outer background and align the content with the surrounding message. Use fills, borders, and padding for elements that need them, such as a selected bar or an individual summary card.

Wrap inline script declarations in an immediately invoked function, as in the example. Prefer names such as `plotTop` for chart coordinates. A top-level `const top` in a classic browser script collides with `window.top` and prevents the whole script from running.

Keep the interaction inside the block. The preview has its own document and blocks fetches and external resources by default. Keep URLs, dependencies, forms, and API calls out of generated material. Treat strings from user input or external data as text. Use DOM text APIs to display them and avoid interpolating them into JavaScript source or inserting them as markup. Include a short Markdown conclusion so the key result stays understandable wherever the conversation is read.
