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

Include small data inline and label the units. For larger visuals, publish a workspace HTML file and its named resources with `preview_ui` and use the returned fence. Use responsive widths, a viewBox for SVG, semantic controls and visible focus. Use `--ui-width` for the actual preview width and `--ui-background` and `--ui-foreground` for colors that follow the WebUI theme.

Let the widget sit directly in the chat. Default to a transparent outer background and align the content with the surrounding message. Use fills, borders, and padding for elements that need them, such as a selected bar or an individual summary card.

Use the browser's regular DOM, Canvas and animation APIs. Files registered with a preview can be read via relative paths such as `fetch('./coast.topojson')`. A published artifact has its own small storage namespace when it is opened in chat.

Keep the interaction inside the preview and package the necessary assets. External HTTPS resources depend on the administrator's allowed origins. Treat strings from user input or external data as text. Use DOM text APIs to display them. Include a short Markdown conclusion so the key result stays understandable wherever the conversation is read.
