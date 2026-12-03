const javascript = new Set(["JavaScript", "JSX"]);

export function supportsFunctionOutline(language) {
  return javascript.has(language) || language === "Python";
}

function previousCode(node) {
  let previous = node.prevSibling;
  while (previous?.name === "BlockComment" || previous?.name === "LineComment") {
    previous = previous.prevSibling;
  }
  return previous;
}

function propertyName(node) {
  const open = node.getChild("[");
  const close = node.getChild("]");
  if (open && close) return { from: open.from, to: close.to };
  return node.getChild("PropertyDefinition") ?? node.getChild("PrivatePropertyDefinition")
    ?? node.getChild("String") ?? node.getChild("Number");
}

function bindingOf(node) {
  while (node.parent?.name === "ParenthesizedExpression") node = node.parent;
  const parent = node.parent;
  const operator = previousCode(node);
  if (parent?.name === "Property" && operator?.name === ":") return propertyName(parent);
  if (operator?.name !== "Equals") return;
  const binding = previousCode(operator);
  if (parent.name === "PropertyDeclaration") return propertyName(parent);
  if (binding?.name === "VariableDefinition") return binding;
  if (parent.name === "AssignmentExpression" && (binding?.name === "VariableName" || binding?.name === "MemberExpression")) {
    return binding;
  }
}

function javascriptName(node) {
  switch (node.name) {
    case "FunctionDeclaration":
      return node.getChild("VariableDefinition");
    case "FunctionExpression":
      return bindingOf(node) ?? node.getChild("VariableDefinition");
    case "ArrowFunction":
      return bindingOf(node);
    case "MethodDeclaration":
    case "Property":
      if (node.getChild("ParamList")) return propertyName(node);
  }
}

function className(node, language) {
  if (language === "Python" && node.name === "ClassDefinition") return node.getChild("VariableName");
  if (javascript.has(language) && (node.name === "ClassDeclaration" || node.name === "ClassExpression")) {
    return node.getChild("VariableDefinition") ?? bindingOf(node);
  }
}

export function functionEntries(tree, source, language) {
  const entries = [];
  const scopes = [];
  tree.iterate({
    enter(ref) {
      const node = ref.node;
      const name = language === "Python"
        ? node.name === "FunctionDefinition" && node.getChild("VariableName")
        : javascriptName(node);
      const scope = name || className(node, language);
      if (scope) {
        const text = source.slice(scope.from, scope.to);
        if (name) {
          const offset = name.from < node.from ? name.from : node.from;
          entries.push({ label: [...scopes.map(item => item.text), text].join("."), offset });
        }
        scopes.push({ from: node.from, to: node.to, name: node.name, text });
      }
    },
    leave(ref) {
      const last = scopes.at(-1);
      if (last?.from === ref.from && last.to === ref.to && last.name === ref.name) scopes.pop();
    },
  });
  return entries;
}
