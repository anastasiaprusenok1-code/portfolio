/*
 * Tiny runtime that renders the portfolio's .dc.html components in a plain web page.
 * Supports: {{ holes }}, <sc-if>, <sc-for>, <dc-import>, <image-slot>, style-hover / style-active,
 * sc-camel-* attributes, and class components (class Component extends DCLogic) with
 * setState / componentDidMount / componentDidUpdate / componentWillUnmount.
 */
(function () {
  'use strict';
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var SOURCES = window.DC_SOURCES || {};
  var defs = {};
  var injected = {};

  /* ---------- helpers ---------- */
  function jsxText(str) {
    if (str.indexOf('\n') === -1 && str.indexOf('\r') === -1) return str;
    var lines = str.split(/\r\n|\n|\r/);
    var lastNonEmpty = -1, i;
    for (i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) lastNonEmpty = i;
    var out = '';
    for (i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\t/g, ' ');
      if (i !== 0) line = line.replace(/^ +/, '');
      if (i !== lines.length - 1) line = line.replace(/ +$/, '');
      if (line) { if (i !== lastNonEmpty) line += ' '; out += line; }
    }
    return out;
  }

  var HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;
  function parseParts(str) {
    var parts = [], last = 0, m;
    HOLE.lastIndex = 0;
    while ((m = HOLE.exec(str))) {
      if (m.index > last) parts.push(str.slice(last, m.index));
      parts.push({ p: m[1] });
      last = m.index + m[0].length;
    }
    if (last < str.length) parts.push(str.slice(last));
    return parts;
  }

  function lookup(scope, path) {
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    var segs = path.split('.');
    var v = scope[segs[0]];
    for (var i = 1; i < segs.length; i++) {
      if (v == null) return undefined;
      v = v[segs[i]];
    }
    return v;
  }

  function evalParts(parts, scope) {
    if (parts.length === 1 && typeof parts[0] === 'object') return lookup(scope, parts[0].p);
    var s = '';
    for (var i = 0; i < parts.length; i++) {
      var x = parts[i];
      if (typeof x === 'string') s += x;
      else { var v = lookup(scope, x.p); if (v != null && v !== false) s += v; }
    }
    return s;
  }

  function camel(s) { return s.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); }); }

  /* hover / active styles become generated classes */
  var styleSheet = null, ruleCache = {}, ruleN = 0;
  function stateClass(kind, css) {
    var key = kind + '|' + css;
    if (ruleCache[key]) return ruleCache[key];
    if (!styleSheet) {
      var el = document.createElement('style');
      el.setAttribute('data-dc', 'states');
      document.head.appendChild(el);
      styleSheet = el.sheet;
    }
    var cls = 'dc' + kind[0] + (++ruleN);
    var decls = css.split(';').map(function (d) { return d.trim(); }).filter(Boolean).map(function (d) {
      return /!important$/.test(d) ? d : d + ' !important';
    }).join(';');
    try { styleSheet.insertRule('.' + cls + ':' + kind + '{' + decls + '}', styleSheet.cssRules.length); } catch (e) {}
    ruleCache[key] = cls;
    return cls;
  }

  /* ---------- template compile ---------- */
  function compileChildren(nodes) {
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var c = compileNode(nodes[i]);
      if (c) out.push(c);
    }
    return out;
  }

  function compileNode(n) {
    if (n.nodeType === 3) {
      var t = jsxText(n.nodeValue);
      if (!t) return null;
      return { t: 'text', parts: parseParts(t) };
    }
    if (n.nodeType !== 1) return null;
    var tag = n.localName;
    if (tag === 'helmet' || tag === 'script') return null;
    var attrs = [];
    for (var i = 0; i < n.attributes.length; i++) {
      var a = n.attributes[i];
      attrs.push({ name: a.name, parts: parseParts(a.value) });
    }
    function attr(name) {
      for (var j = 0; j < attrs.length; j++) if (attrs[j].name === name) return attrs[j].parts;
      return null;
    }
    if (tag === 'sc-if') return { t: 'if', cond: attr('value') || [''], kids: compileChildren(n.childNodes) };
    if (tag === 'sc-for') return { t: 'for', list: attr('list') || [''], as: (n.getAttribute('as') || 'item'), kids: compileChildren(n.childNodes) };
    if (tag === 'dc-import') return { t: 'imp', name: n.getAttribute('name'), style: attr('style') };
    if (tag === 'image-slot') return { t: 'slot', attrs: attrs };
    return { t: 'el', tag: tag, svg: n.namespaceURI === SVG_NS, attrs: attrs, kids: compileChildren(n.childNodes) };
  }

  /* ---------- template render -> vnodes ---------- */
  function renderT(tnodes, scope, out) {
    for (var i = 0; i < tnodes.length; i++) {
      var n = tnodes[i];
      if (n.t === 'text') {
        var tv = evalParts(n.parts, scope);
        out.push({ type: '#text', text: tv == null || tv === false ? '' : String(tv) });
      } else if (n.t === 'if') {
        if (evalParts(n.cond, scope)) renderT(n.kids, scope, out);
      } else if (n.t === 'for') {
        var list = evalParts(n.list, scope) || [];
        for (var k = 0; k < list.length; k++) {
          var s = Object.create(scope);
          s[n.as] = list[k];
          renderT(n.kids, s, out);
        }
      } else if (n.t === 'imp') {
        var st = n.style ? evalParts(n.style, scope) : null;
        out.push({ type: 'div', svg: false, props: st ? { style: st } : {}, children: [{ type: getComponent(n.name), props: {} }] });
      } else if (n.t === 'slot') {
        var a = {};
        for (var q = 0; q < n.attrs.length; q++) a[n.attrs[q].name] = evalParts(n.attrs[q].parts, scope);
        var shape = a.shape, r = shape === 'circle' ? '50%' : shape === 'rounded' ? ((a.radius || 12) + 'px') : '0';
        var kids = a.src ? [{ type: 'img', svg: false, props: { src: a.src, alt: '', style: 'display:block;width:100%;height:100%;object-fit:cover' }, children: [] }] : [];
        out.push({ type: 'div', svg: false, props: { style: (a.style || '') + ';overflow:hidden;border-radius:' + r }, children: kids });
      } else {
        var props = {}, cls = [];
        for (var j = 0; j < n.attrs.length; j++) {
          var at = n.attrs[j], name = at.name, val = evalParts(at.parts, scope);
          if (name.indexOf('hint-') === 0) continue;
          if (name === 'style-hover') { if (val) cls.push(stateClass('hover', String(val))); continue; }
          if (name === 'style-active') { if (val) cls.push(stateClass('active', String(val))); continue; }
          if (name.indexOf('sc-camel-') === 0) name = camel(name.slice(9));
          else if (name.length > 2 && name.indexOf('on') === 0 && name.indexOf('-') === -1) name = 'on' + name.slice(2);
          props[name] = val;
        }
        if (cls.length) props['class'] = (props['class'] ? props['class'] + ' ' : '') + cls.join(' ');
        out.push({ type: n.tag, svg: n.svg, props: props, children: renderT(n.kids, scope, []) });
      }
    }
    return out;
  }

  /* ---------- DOM ---------- */
  var BOOL = { muted: 'muted', autoPlay: 'autoplay', autoplay: 'autoplay', playsInline: 'playsinline', playsinline: 'playsinline', loop: 'loop', disabled: 'disabled', checked: 'checked' };
  var BOOL_PROP = { muted: 'muted', autoplay: 'autoplay', playsinline: 'playsInline', loop: 'loop', disabled: 'disabled', checked: 'checked' };

  function setProp(dom, name, val, svg) {
    if (name === 'ref') { if (val && typeof val === 'object') val.current = dom; else if (typeof val === 'function') val(dom); return; }
    if (name.length > 2 && name[0] === 'o' && name[1] === 'n') {
      var ev = name.slice(2).toLowerCase();
      if (ev === 'change' && (dom.tagName === 'INPUT' || dom.tagName === 'TEXTAREA')) ev = 'input';
      if (!dom.__l) { dom.__l = {}; dom.__lp = function (e) { var h = dom.__l[e.type]; if (typeof h === 'function') return h(e); }; }
      if (typeof val === 'function' && !(ev in dom.__l)) dom.addEventListener(ev, dom.__lp, ev === 'wheel' ? { passive: false } : false);
      if (typeof val === 'function' || ev in dom.__l) dom.__l[ev] = val;
      return;
    }
    if (name === 'style') {
      if (val == null || val === false || val === '') dom.removeAttribute('style');
      else dom.setAttribute('style', String(val));
      return;
    }
    if (!svg && name === 'value' && 'value' in dom) {
      var sv = val == null ? '' : String(val);
      if (dom.value !== sv) dom.value = sv;
      return;
    }
    if (BOOL[name]) {
      var attrName = BOOL[name];
      var on = val === '' || val === true || (!!val && val !== 'false');
      try { dom[BOOL_PROP[attrName]] = on; } catch (e) {}
      if (on) dom.setAttribute(attrName, ''); else dom.removeAttribute(attrName);
      return;
    }
    if (val == null || val === false) { dom.removeAttribute(name); return; }
    if (typeof val === 'function' || typeof val === 'object') return;
    try { dom.setAttribute(name, val === true ? '' : String(val)); } catch (e) {}
  }

  function diffProps(dom, oldP, newP, svg) {
    var k;
    for (k in oldP) if (!(k in newP)) setProp(dom, k, undefined, svg);
    for (k in newP) if (newP[k] !== oldP[k] || k === 'value') setProp(dom, k, newP[k], svg);
  }

  var pendingMounts = [], pendingUpdates = [], pendingCbs = [];

  function createNode(v) {
    if (v.type === '#text') { v.dom = document.createTextNode(v.text); return v.dom; }
    if (typeof v.type === 'function') return mountComponent(v);
    var dom = v.svg ? document.createElementNS(SVG_NS, v.type) : document.createElement(v.type);
    v.dom = dom;
    var refVal = null;
    for (var k in v.props) { if (k === 'ref') { refVal = v.props[k]; continue; } setProp(dom, k, v.props[k], v.svg); }
    for (var i = 0; i < v.children.length; i++) dom.appendChild(createNode(v.children[i]));
    if (refVal) setProp(dom, 'ref', refVal, v.svg);
    return dom;
  }

  function unmount(v) {
    if (!v) return;
    if (typeof v.type === 'function') {
      var inst = v.inst;
      if (inst && inst.__mounted) {
        inst.__mounted = false;
        if (inst.componentWillUnmount) { try { inst.componentWillUnmount(); } catch (e) { console.error(e); } }
        (inst.__kids || []).forEach(unmount);
      }
      return;
    }
    if (v.props && v.props.ref && typeof v.props.ref === 'object' && v.props.ref.current === v.dom) v.props.ref.current = null;
    if (v.children) v.children.forEach(unmount);
  }

  function patch(parent, o, n) {
    if (o.type !== n.type || (o.svg !== n.svg)) {
      var d = createNode(n);
      parent.replaceChild(d, o.dom);
      unmount(o);
      return;
    }
    n.dom = o.dom;
    if (n.type === '#text') { if (o.text !== n.text) n.dom.nodeValue = n.text; return; }
    if (typeof n.type === 'function') {
      n.inst = o.inst;
      updateComponent(n.inst, n.props);
      return;
    }
    diffProps(n.dom, o.props, n.props, n.svg);
    patchChildren(n.dom, o.children, n.children);
  }

  function patchChildren(dom, oc, nc) {
    var i;
    for (i = 0; i < nc.length; i++) {
      if (i < oc.length) patch(dom, oc[i], nc[i]);
      else dom.appendChild(createNode(nc[i]));
    }
    for (i = nc.length; i < oc.length; i++) {
      if (oc[i].dom && oc[i].dom.parentNode === dom) dom.removeChild(oc[i].dom);
      unmount(oc[i]);
    }
  }

  /* ---------- components ---------- */
  function DCLogic(props) {
    this.props = props || {};
    this.state = {};
    this.__cbs = [];
  }
  DCLogic.prototype.setState = function (u, cb) {
    var add = typeof u === 'function' ? u(this.state, this.props) : u;
    if (!this.__prevState) this.__prevState = this.state;
    if (add) this.state = Object.assign({}, this.state, add);
    if (cb) this.__cbs.push(cb);
    schedule(this);
  };
  DCLogic.prototype.forceUpdate = function (cb) { if (cb) this.__cbs.push(cb); schedule(this); };
  DCLogic.prototype.__render = function () {
    var vals = this.renderVals ? this.renderVals() : {};
    return renderT(this.constructor.__def.nodes, vals || {}, []);
  };

  function mountComponent(v) {
    var C = v.type;
    var inst = new C(Object.assign({}, C.__defaults, v.props));
    if (!inst.__cbs) inst.__cbs = [];
    v.inst = inst;
    var host = document.createElement('div');
    host.style.display = 'contents';
    host.setAttribute('data-dc', C.__name);
    inst.__host = host;
    v.dom = host;
    try { inst.__kids = inst.__render(); } catch (e) { console.error('[dc] render ' + C.__name, e); inst.__kids = []; }
    for (var i = 0; i < inst.__kids.length; i++) host.appendChild(createNode(inst.__kids[i]));
    inst.__mounted = true;
    if (inst.componentDidMount) pendingMounts.push(inst);
    return host;
  }

  function rerender(inst, prevProps, prevState) {
    var nk;
    try { nk = inst.__render(); } catch (e) { console.error('[dc] render ' + inst.constructor.__name, e); return; }
    patchChildren(inst.__host, inst.__kids, nk);
    inst.__kids = nk;
    if (inst.componentDidUpdate) pendingUpdates.push([inst, prevProps, prevState]);
  }

  function updateComponent(inst, props) {
    var prevProps = inst.props, prevState = inst.__prevState || inst.state;
    inst.__prevState = null;
    inst.props = Object.assign({}, inst.constructor.__defaults, props);
    rerender(inst, prevProps, prevState);
    dirty.delete(inst);
    if (inst.__cbs.length) { pendingCbs.push.apply(pendingCbs, inst.__cbs); inst.__cbs = []; }
  }

  var dirty = new Set(), scheduled = false;
  function schedule(inst) {
    dirty.add(inst);
    if (!scheduled) { scheduled = true; Promise.resolve().then(flush); }
  }
  function flush() {
    scheduled = false;
    var guard = 0;
    while (dirty.size && guard++ < 50) {
      var list = Array.from(dirty);
      dirty.clear();
      list.forEach(function (inst) {
        if (!inst.__mounted) return;
        var prevState = inst.__prevState || inst.state;
        inst.__prevState = null;
        rerender(inst, inst.props, prevState);
        if (inst.__cbs.length) { pendingCbs.push.apply(pendingCbs, inst.__cbs); inst.__cbs = []; }
      });
    }
    runLifecycle();
  }
  function runLifecycle() {
    var mounts = pendingMounts.splice(0), updates = pendingUpdates.splice(0), cbs = pendingCbs.splice(0);
    mounts.forEach(function (inst) { if (inst.__mounted) { try { inst.componentDidMount(); } catch (e) { console.error(e); } } });
    updates.forEach(function (u) { if (u[0].__mounted) { try { u[0].componentDidUpdate(u[1], u[2]); } catch (e) { console.error(e); } } });
    cbs.forEach(function (cb) { try { cb(); } catch (e) { console.error(e); } });
    if (pendingMounts.length || pendingUpdates.length || pendingCbs.length) runLifecycle();
  }

  function injectHelmet(helmet) {
    if (!helmet) return;
    Array.prototype.forEach.call(helmet.children, function (el) {
      var tag = el.localName;
      if (tag === 'link') {
        var href = el.getAttribute('href');
        var key = 'link|' + el.getAttribute('rel') + '|' + href;
        if (injected[key]) return;
        injected[key] = 1;
        var l = document.createElement('link');
        Array.prototype.forEach.call(el.attributes, function (a) { l.setAttribute(a.name, a.value); });
        document.head.appendChild(l);
      } else if (tag === 'style') {
        var txt = el.textContent;
        if (injected['style|' + txt]) return;
        injected['style|' + txt] = 1;
        var s = document.createElement('style');
        s.textContent = txt;
        document.head.appendChild(s);
      }
    });
  }

  var ReactShim = { createRef: function () { return { current: null }; } };

  function getComponent(name) {
    if (defs[name]) return defs[name];
    var src = SOURCES[name];
    if (!src) {
      console.error('[dc] missing component ' + name);
      var Empty = function (p) { DCLogic.call(this, p); };
      Empty.prototype = Object.create(DCLogic.prototype);
      Empty.__def = { nodes: [] }; Empty.__defaults = {}; Empty.__name = name;
      return (defs[name] = Empty);
    }
    var doc = new DOMParser().parseFromString('<!doctype html><html><head></head><body>' + src + '</body></html>', 'text/html');
    var xdc = doc.querySelector('x-dc');
    var helmet = xdc ? xdc.querySelector('helmet') : null;
    injectHelmet(helmet);
    var nodes = [];
    if (xdc) {
      Array.prototype.forEach.call(xdc.childNodes, function (c) {
        if (c.nodeType === 3 && !/\S/.test(c.nodeValue)) return;
        var cn = compileNode(c);
        if (cn) nodes.push(cn);
      });
    }
    var script = doc.querySelector('script[data-dc-script]');
    var defaults = {};
    if (script && script.getAttribute('data-props')) {
      try {
        var spec = JSON.parse(script.getAttribute('data-props'));
        Object.keys(spec).forEach(function (k) { if (k[0] !== '$' && spec[k] && 'default' in spec[k]) defaults[k] = spec[k]['default']; });
      } catch (e) {}
    }
    var Base = function (p) { DCLogic.call(this, p); };
    Base.prototype = Object.create(DCLogic.prototype);
    Base.prototype.constructor = Base;
    var Cls;
    try {
      Cls = new Function('DCLogic', 'React', '"use strict";\n' + (script ? script.textContent : 'class Component extends DCLogic {}') + '\nreturn Component;')(asClass(Base), ReactShim);
    } catch (e) {
      console.error('[dc] script ' + name, e);
      Cls = asClass(Base);
    }
    Cls.__def = { nodes: nodes };
    Cls.__defaults = defaults;
    Cls.__name = name;
    defs[name] = Cls;
    return Cls;
  }

  /* ES class syntax needs a real class to extend */
  function asClass(Base) {
    var C = class extends DCLogicClass {};
    return C;
  }
  class DCLogicClass {
    constructor(props) { this.props = props || {}; this.state = {}; this.__cbs = []; }
  }
  Object.getOwnPropertyNames(DCLogic.prototype).forEach(function (k) {
    if (k !== 'constructor') DCLogicClass.prototype[k] = DCLogic.prototype[k];
  });

  function mount(name, el) {
    var C = getComponent(name);
    var v = { type: C, props: {} };
    el.appendChild(createNode(v));
    runLifecycle();
    return v.inst;
  }

  window.DC = { mount: mount };
})();
