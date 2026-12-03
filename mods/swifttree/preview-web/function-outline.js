const javascript = new Set(["JavaScript", "JSX"]);
const cFamily = new Set(["C", "C++"]);
const cDeclaration = new Set(["Declaration", "FieldDeclaration", "FunctionDefinition"]);
const cDeclarator = new Set([
  "AttributedDeclarator", "FunctionDeclarator", "InitDeclarator",
  "ParenthesizedDeclarator", "PointerDeclarator", "ReferenceDeclarator",
]);
const cIdentifier = new Set(["Identifier", "FieldIdentifier", "ScopedIdentifier", "DestructorName", "OperatorName"]);

export function supportsFunctionOutline(language) {
  return javascript.has(language) || language === "Python" || cFamily.has(language);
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

function cFunction(node) {
  let name;
  let parameters;
  if (node.name === "FunctionDeclarator") {
    parameters = node.getChild("ParameterList");
    if (!parameters) return;
    name = previousCode(parameters);
    while (name?.name === "ParenthesizedDeclarator") {
      name = name.getChild("ParenthesizedDeclarator")
        ?? name.getChild("Identifier") ?? name.getChild("FieldIdentifier") ?? name.getChild("ScopedIdentifier");
    }
    if (!cIdentifier.has(name?.name)) return;
  } else if (node.name === "OperatorCast") {
    const declarator = node.getChild("AbstractFunctionDeclarator");
    parameters = declarator?.getChild("ParameterList");
    if (!parameters) return;
    name = { from: node.from, to: declarator.from };
  } else {
    return;
  }

  // Parameters, aliases and function-pointer variables do not introduce functions.
  let declaration = node.parent;
  while (cDeclarator.has(declaration?.name)) declaration = declaration.parent;
  if (cDeclaration.has(declaration?.name)) {
    return { name, parameters, friend: declaration.parent?.name === "FriendDeclaration" };
  }
}

function enclosingScopeName(node, language, source) {
  let name;
  if (language === "Python" && node.name === "ClassDefinition") name = node.getChild("VariableName");
  if (javascript.has(language) && (node.name === "ClassDeclaration" || node.name === "ClassExpression")) {
    name = node.getChild("VariableDefinition") ?? bindingOf(node);
  }
  if (cFamily.has(language)) {
    if (node.name === "NamespaceDefinition") {
      return node.getChildren("Identifier").map(part => source.slice(part.from, part.to)).join("::");
    }
    if (["ClassSpecifier", "StructSpecifier", "UnionSpecifier"].includes(node.name)) {
      name = node.getChild("TypeIdentifier") ?? node.getChild("ScopedTypeIdentifier");
    }
  }
  if (name) return source.slice(name.from, name.to);
}

export function functionEntries(tree, source, language) {
  const entries = [];
  const scopes = [];
  const isC = cFamily.has(language);
  tree.iterate({
    enter(ref) {
      const node = ref.node;
      const signature = isC ? cFunction(node) : undefined;
      const name = language === "Python"
        ? node.name === "FunctionDefinition" && node.getChild("VariableName")
        : isC ? signature?.name : javascriptName(node);
      const text = name ? source.slice(name.from, name.to).trim() : enclosingScopeName(node, language, source);
      if (text) {
        if (name) {
          const offset = isC ? name.from : Math.min(name.from, node.from);
          const enclosing = signature?.friend
            ? scopes.filter(item => item.name === "NamespaceDefinition")
            : scopes;
          const separator = isC ? "::" : ".";
          const prefix = enclosing.map(item => item.text).join(separator);
          const alreadyQualified = (signature?.friend && name.name === "ScopedIdentifier")
            || (isC && text.startsWith(prefix + separator));
          const qualified = prefix && !alreadyQualified ? prefix + separator + text : text;
          const parameters = signature
            ? source.slice(signature.parameters.from, signature.parameters.to).replace(/\s+/g, " ")
            : "";
          entries.push({ label: qualified + parameters, offset });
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
