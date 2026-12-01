---
name: generative-ui
description: Optional patterns for advanced visual and interactive design in Hermes WebUI.
version: 1.1.0
metadata:
  hermes:
    tags: [webui, visualization, html, svg]
    category: web-development
---

# Generative UI

Consult this optional reference for more involved visual or interactive work in Hermes WebUI. The WebUI platform prompt already covers when to produce a visual and how to emit one. Keep prose and ordinary answers in Markdown. When the rendering surface is unknown, follow the user's explicit format request or use Markdown.

## When to use it

- Use HTML cards or tables for a short dashboard, comparison, or status summary.
- Use SVG for illustrations, maps, diagrams and algorithm walkthroughs. Use CSS animation or Canvas 2D for motion and procedural artwork. Add controls when interaction helps the reader explore the subject or complete a task.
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

Include the relevant data directly and label the units. Use inline CSS, standard JavaScript, and inline SVG. Use responsive widths, a viewBox for SVG, semantic controls and visible focus. Use `--ui-background` and `--ui-foreground` for colors that follow the WebUI theme.

Let the widget sit directly in the chat. Default to a transparent outer background and align the content with the surrounding message. Use fills, borders, and padding for elements that need them, such as a selected bar or an individual summary card.

Wrap inline script declarations in an immediately invoked function, as in the example. Attach events with `addEventListener`. The preview provides local document queries, text and style updates, timers, animation frames, and Canvas 2D.

Keep the interaction inside the block. The preview has its own document and blocks fetches and external resources by default. Keep URLs, dependencies, forms, and API calls out of generated material. Treat strings from user input or external data as text. Use DOM text APIs to display them and avoid interpolating them into JavaScript source or inserting them as markup. Include a short Markdown conclusion so the key result stays understandable wherever the conversation is read.
