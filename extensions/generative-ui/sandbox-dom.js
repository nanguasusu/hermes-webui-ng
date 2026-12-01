'use strict';

const HermesPreviewDom = (() => {
  const HTML = 'http://www.w3.org/1999/xhtml';
  const SVG = 'http://www.w3.org/2000/svg';
  const words = text => new Set(text.split(/\s+/));
  const htmlTags = words(
    'a article aside b blockquote br button canvas caption code col colgroup dd details div dl dt em fieldset ' +
    'figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input kbd label legend li main mark meter nav ol ' +
    'option optgroup output p pre progress q s samp section select small span strong sub summary sup table tbody ' +
    'td textarea tfoot th thead time tr u ul var wbr'
  );
  const svgTags = words(
    'svg g defs symbol use rect circle ellipse line polyline polygon path text tspan textPath title desc ' +
    'linearGradient radialGradient stop clipPath mask pattern filter feGaussianBlur feOffset feColorMatrix ' +
    'feBlend feComposite feFlood feMerge feMergeNode feTurbulence feDisplacementMap feDropShadow'
  );
  const attributes = words(
    'id class title lang dir role hidden tabindex alt width height type value placeholder min max step checked ' +
    'disabled readonly selected multiple open for name rows cols colspan rowspan scope datetime autocomplete ' +
    'viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy rotate d points transform ' +
    'fill fill-opacity fill-rule clip-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin ' +
    'stroke-dasharray stroke-dashoffset stroke-miterlimit opacity color vector-effect text-anchor ' +
    'dominant-baseline alignment-baseline letter-spacing font-size font-weight font-family lengthAdjust textLength ' +
    'gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity clip-path clipPathUnits ' +
    'mask maskUnits maskContentUnits patternUnits patternContentUnits patternTransform filter filterUnits ' +
    'primitiveUnits stdDeviation in in2 result mode operator k1 k2 k3 k4 values flood-color flood-opacity ' +
    'baseFrequency numOctaves seed scale xChannelSelector yChannelSelector'
  );
  const inputTypes = words('text search number range checkbox radio color date time tel');
  const references = ['filter', 'clip-path', 'mask', 'fill', 'stroke'];
  const fragment = /^#[a-zA-Z0-9_.:-]{1,128}$/;
  const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  const properties = new Set(['value', 'checked', 'disabled', 'className', 'id', 'textContent']);
  const canvasDimensions = new Set(['width', 'height']);
  const maxNodes = 1800;

  function create(tag, ns) {
    if (ns === HTML && htmlTags.has(tag)) {
      const node = document.createElement(tag);
      if (tag === 'button') node.type = 'button';
      return node;
    }
    if (ns === SVG && svgTags.has(tag)) return document.createElementNS(SVG, tag);
    return null;
  }

  function applyStyle(node, text) {
    node.style.cssText = text; // The document CSP permits only inline raster image data.
  }

  function setAttribute(node, name, value) {
    if (value.length > 262144) throw new RangeError('Attribute is too long');
    if (name === 'style') {
      applyStyle(node, value);
      return;
    }
    if (name === 'src' && node.localName === 'img' && raster.test(value)) {
      node.setAttribute(name, value);
      return;
    }
    if ((name === 'href' || name === 'xlink:href') && node.namespaceURI === SVG
        && ['use', 'textPath'].includes(node.localName) && fragment.test(value)) {
      node.setAttribute('href', value);
      return;
    }
    if (!attributes.has(name) && !/^(?:aria|data)-[a-z0-9_.:-]{1,64}$/.test(name)) return;
    if (name === 'type' && (node.localName === 'button'
        || (node.localName === 'input' && !inputTypes.has(value.toLowerCase())))) return;
    if (node.localName === 'canvas' && canvasDimensions.has(name)) {
      const size = Number(value);
      if (!Number.isInteger(size) || size < 0 || size > 1600) throw new RangeError('Canvas is too large');
    }
    if (references.includes(name) && /url\s*\(/i.test(value)
        && !/^url\(\s*["']?#[a-zA-Z0-9_.:-]{1,128}["']?\s*\)$/.test(value)) return;
    node.setAttribute(name, value);
  }

  function appendStyle(text) {
    // replaceSync drops stylesheet imports without requesting them. The
    // enforced document policy also denies external URLs in declarations.
    const parsed = new CSSStyleSheet();
    parsed.replaceSync(text);
    const style = document.createElement('style');
    style.textContent = Array.from(parsed.cssRules, rule => rule.cssText).join('\n');
    document.head.append(style);
  }

  function loadMarkup(parent, source, collectScripts = false) {
    const template = document.createElement('template');
    template.innerHTML = source;
    const scripts = [];
    let count = 0;
    function project(raw, target) {
      if (++count > maxNodes) throw new RangeError('Preview markup is too large');
      if (raw.nodeType === 3) {
        target.append(document.createTextNode(raw.nodeValue));
        return;
      }
      if (raw.nodeType !== 1) return;
      if (raw.namespaceURI === HTML) {
        if (raw.localName === 'script') {
          const type = (raw.getAttribute('type') || '').toLowerCase().trim();
          if (collectScripts && !raw.hasAttribute('src')
              && ['', 'text/javascript', 'application/javascript'].includes(type)) scripts.push(raw.textContent);
          return;
        }
        if (raw.localName === 'style') {
          if (collectScripts) appendStyle(raw.textContent);
          return;
        }
        if (raw.localName === 'form') {
          for (const child of raw.childNodes) project(child, target);
          return;
        }
      }
      const node = create(raw.localName, raw.namespaceURI);
      if (!node) return;
      for (const {name, value} of raw.attributes) setAttribute(node, name, value);
      for (const child of raw.childNodes) project(child, node);
      target.append(node);
    }
    const result = document.createDocumentFragment();
    for (const node of template.content.childNodes) project(node, result);
    parent.replaceChildren(result);
    return scripts;
  }

  function getProperty(node, name) {
    if (!properties.has(name)) return null;
    if (name === 'className') return node.getAttribute('class') || '';
    return node[name];
  }

  function setProperty(node, name, value) {
    if (!properties.has(name)) return;
    if (name === 'className') setAttribute(node, 'class', String(value));
    else if (name === 'checked' || name === 'disabled') node[name] = Boolean(value);
    else node[name] = String(value);
  }

  return {create, setAttribute, loadMarkup, getProperty, setProperty, HTML, SVG, maxNodes};
})();
