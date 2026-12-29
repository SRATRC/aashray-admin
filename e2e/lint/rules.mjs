// Rules for mistakes that keep coming back in the panel. Each message says what to do instead.
const TYPED_BY_SOMEONE_ELSE = /(?<!capa)(name|issuedto|comment|note|remark|reason|address|center|centre|city|state|country|speaker|title|description|label|detail|issue|area|luggage|request|response|answer|text|message|email|purpose|point|bookedby|updatedby|createdby|requested|notes|venue|location|options?|value)s?$/i;
const MONEY = /(amount|fees?|credits?|price|charges?|balance|total|discount|refund|due|cost|rate)$/i;
const ESCAPES = /^(esc|escape|sanitize|encodeURI)|^(Number|parseInt|parseFloat|formatDate|formatCurrency|JSON)$/i;
const HTML = /<\/?[a-z][\w-]*[\s>/]|<\/?[a-z][\w-]*$/i;

const nameOf = (n) => (n?.type === 'ChainExpression' ? nameOf(n.expression) : n?.type === 'MemberExpression' ? (n.computed ? n.property.value : n.property.name) : n?.type === 'Identifier' ? n.name : null);
const declaredAs = (ctx, id) => {
  for (let s = ctx.sourceCode.getScope(id); s; s = s.upper) {
    const v = s.set.get(id.name);
    if (v) return v.defs[0]?.node.type === 'VariableDeclarator' && v.defs[0].node.id.type === 'Identifier' ? v.defs[0].node.init : null;
  }
  return null;
};

/** The part of an expression that can carry text typed by a person, or null when there is none. */
function typedText(ctx, n, depth = 0) {
  if (!n || depth > 6) return null;
  const go = (x) => typedText(ctx, x, depth + 1);
  switch (n.type) {
    case 'ChainExpression': return go(n.expression);
    case 'MemberExpression': return TYPED_BY_SOMEONE_ELSE.test(nameOf(n) || '') && !/^(style|dataset|classList|CONFIG|e|err|error)$/.test(nameOf(n.object) || '') ? n : null;
    case 'Identifier': return go(declaredAs(ctx, n));
    case 'LogicalExpression': return go(n.left) || go(n.right);
    case 'ConditionalExpression': return go(n.consequent) || go(n.alternate);
    case 'BinaryExpression': return n.operator === '+' ? go(n.left) || go(n.right) : null;
    case 'TemplateLiteral': return HTML.test(n.quasis.map((q) => q.value.raw).join('')) ? null : n.expressions.map(go).find(Boolean) || null; // HTML inside is reported on its own
    case 'CallExpression': {
      const called = nameOf(n.callee);
      if (ESCAPES.test(called || '')) return null;
      if (n.callee.type === 'MemberExpression' && /^(trim|toUpperCase|toLowerCase|toString|slice|substring|replace|replaceAll|join|split|padEnd|concat)$/.test(called)) {
        // .replace(/</g, …) is an escape written by hand
        return /replace/.test(called) && /&(lt|amp|quot|#39|#x27);/.test(ctx.sourceCode.getText(n)) ? null : go(n.callee.object);
      }
      return called === 'String' ? go(n.arguments[0]) : null;
    }
    default: return null;
  }
}

export default {
  rules: {
    // A name like <b>Test</b> breaks the page, and a name can carry a script that acts as the staff member.
    'escape-typed-text': {
      create(ctx) {
        const report = (n) => ctx.report({ node: n, message: `"${ctx.sourceCode.getText(n)}" is typed by a person and goes into the page as HTML. Wrap it in escapeHtml(…).` });
        return {
          TemplateLiteral(node) {
            if (!HTML.test(node.quasis.map((q) => q.value.raw).join('${}'))) return;
            for (const e of node.expressions) { const bad = typedText(ctx, e); if (bad) report(bad); }
          },
          BinaryExpression(node) {
            if (node.operator !== '+' || node.parent.type === 'BinaryExpression') return;
            const parts = [];
            for (let n = node; n; n = n.type === 'BinaryExpression' && n.operator === '+' ? (parts.push(n.right), n.left) : (parts.push(n), null));
            if (!parts.some((p) => p.type === 'Literal' && typeof p.value === 'string' && HTML.test(p.value))) return;
            for (const p of parts) { const bad = p.type === 'TemplateLiteral' ? null : typedText(ctx, p); if (bad) report(bad); }
          },
          AssignmentExpression(node) {
            if (!/^(innerHTML|outerHTML)$/.test(nameOf(node.left) || '')) return;
            const bad = node.right.type === 'MemberExpression' || node.right.type === 'Identifier' ? typedText(ctx, node.right) : null;
            if (bad) report(bad);
          }
        };
      }
    },
    // The backend sends money as text, so "500" + "200" shows 500200.
    'add-money-as-numbers': {
      create(ctx) {
        const isMoney = (n) => ['MemberExpression', 'ChainExpression'].includes(n?.type) && MONEY.test(nameOf(n) || '');
        const bare = (n) => (n?.type === 'LogicalExpression' ? bare(n.left) : isMoney(n) ? n : null);
        const say = (n) => ctx.report({ node: n, message: `"${ctx.sourceCode.getText(n)}" may be text, and adding text joins the digits. Use Number(…).` });
        return {
          BinaryExpression(n) {
            if (n.operator !== '+') return;
            const other = (x) => x.type === 'Literal' && typeof x.value === 'string';
            if (other(n.left) || other(n.right) || n.left.type === 'TemplateLiteral' || n.right.type === 'TemplateLiteral') return;
            const right = bare(n.right);
            const left = bare(n.left);
            if (right || left) say(right || left);
          },
          AssignmentExpression(n) {
            const right = n.operator === '+=' && bare(n.right);
            if (right) say(right);
          }
        };
      }
    },
    // toISOString() is London time. Until 5:30 in the morning in India it gives yesterday.
    'india-date': {
      create: (ctx) => ({
        CallExpression(n) {
          if (nameOf(n.callee) !== 'toISOString' || /formatDate\.js$/.test(ctx.filename)) return; // the helper itself does it right
          const p = n.parent;
          const cut = p.type === 'MemberExpression' && p.object === n && p.parent.type === 'CallExpression' && /^(split|slice|substring|substr)$/.test(nameOf(p));
          if (!cut) return;
          const from = n.callee.object;
          // A date built from a plain "2026-12-29" is already London midnight, so it stays right.
          if (from.type === 'NewExpression' && from.arguments.length === 1 && from.arguments[0].type !== 'Identifier') return;
          ctx.report({ node: n, message: 'This gives London\'s date, which is yesterday in India until 5:30 am. Use toInputDate(…) from formatDate.js.' });
        }
      })
    }
  }
};
