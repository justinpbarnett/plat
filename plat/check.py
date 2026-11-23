import difflib
import json
import re
from pathlib import Path
from posixpath import basename, dirname, normpath, splitext

from plat import store
from plat.files import LANGUAGES as SOURCE_LANGUAGES

MAX_SHOWN = 50
MAX_ROLE_LENGTH = 120
JSON_LINE_ESCAPES = str.maketrans({"\x85": "\\u0085", "\u2028": "\\u2028", "\u2029": "\\u2029"})

ELEMENT_KINDS = ["package", "class", "interface", "enum", "struct", "record", "utility"]
CLASSIFIER_KINDS = [kind for kind in ELEMENT_KINDS if kind != "package"]
MEMBER_KINDS = ["field", "method", "literal"]
RELATIONSHIP_KINDS = ["generalization", "realization", "composition", "aggregation", "association", "dependency"]
GENERALIZATION_BASE_KINDS = {
    "class": ["class"],
    "interface": ["interface"],
    "enum": ["class", "enum"],
    "record": ["record"],
}
WEB_LANGUAGES = ["typescript", "javascript", "vue"]
MODULE_LANGUAGES = ["python", *WEB_LANGUAGES]
LANGUAGES = [*MODULE_LANGUAGES, "csharp"]
WEB_ID_SUFFIX = r"~(?:[2-9]|[1-9][0-9]+)"
UNKNOWN_PARENT = object()
ELEMENT_HIDDEN = ["test", "private", "dunder"]
MEMBER_HIDDEN = ["private", "dunder"]
VISIBILITIES = ["+", "-", "#", "~"]
MULTIPLICITIES = ["1", "0..1", "0..*"]
DIRECTIONS = ["down", "right"]

ELEMENT_KEYS = ["kind", "name", "parent", "language", "path", "line", "stereotypes", "abstract", "doc", "hidden", "members"]
MEMBER_KEYS = ["kind", "name", "type", "params", "visibility", "static", "abstract", "hidden", "path", "line"]
RELATIONSHIP_KEYS = ["kind", "from", "to", "label", "multiplicity", "path", "line"]
COMPONENT_KEYS = ["id", "name", "role", "packages"]
LINK_KEYS = ["kind", "from", "to", "label"]
OVERLAY_KEYS = ["components", "roles", "links", "hidden", "layout", "basis"]
LAYOUT_KEYS = ["direction", "packages"]
PACKAGE_LAYOUT_KEYS = ["direction"]
MODEL_KEYS = ["format", "facts", "overlay"]
FACTS_KEYS = ["extracted", "files", "skipped", "elements", "relationships"]


def quoted(value) -> str:
    text = json.dumps(value, ensure_ascii=False).translate(JSON_LINE_ESCAPES)
    return text.encode("utf-8", errors="backslashreplace").decode("utf-8")


def one_of(options: list[str]) -> str:
    return ", ".join(quoted(option) for option in options)


def is_number(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


class Problems:
    def __init__(self):
        self.found: list[str] = []
        self.elements: dict = {}
        self.component_ids: set[str] = set()
        self.namespaces: set[str] = set()
        self.sources: SourcePackages

    def add(self, path: str, problem: str, fix: str, suggestion: str | None = None) -> None:
        guess = f' did you mean {quoted(suggestion)}?' if suggestion else ""
        self.found.append(f"{path}: {problem};{guess} {fix}")

    def closest(self, value: str, candidates) -> str | None:
        matches = difflib.get_close_matches(value, candidates, n=1)
        return matches[0] if matches else None

    def missing_id(self, path: str, value, fix: str, candidates=None) -> None:
        if not isinstance(value, str):
            self.add(path, f"expected an element id string but found {quoted(value)}", fix)
            return
        suggestion = self.closest(value, self.elements if candidates is None else candidates)
        problem = "no element has this id"
        if not path.endswith(f"[{quoted(value)}]"):
            problem += f" ({quoted(value)})"
        if path.startswith("overlay."):
            fix += " The element is gone."
        self.add(path, problem, fix, suggestion)

    def unknown_keys(self, path: str, value: dict, allowed: list[str]) -> None:
        for key in value:
            if key not in allowed:
                self.add(f"{path}[{quoted(key)}]", "unknown key", f"Remove it; the keys are {one_of(allowed)}.", self.closest(key, allowed))

    def require_dict(self, path: str, value) -> bool:
        if isinstance(value, dict):
            return True
        self.add(path, f"expected an object but found {quoted(value)}", "Replace it with an object.")
        return False

    def require_list(self, path: str, value) -> bool:
        if isinstance(value, list):
            return True
        self.add(path, f"expected a list but found {quoted(value)}", "Replace it with a list.")
        return False

    def require_string(self, path: str, value, required: bool = True) -> bool:
        if isinstance(value, str) and (value or not required):
            return True
        expected = "a non-empty string" if required else "a string"
        self.add(path, f"expected {expected} but found {quoted(value)}", "Set a string.")
        return False

    def require_choice(self, path: str, value, options: list[str]) -> bool:
        if isinstance(value, str) and value in options:
            return True
        self.add(path, f"{quoted(value)} is not allowed", f"Use one of {one_of(options)}.", self.closest(value, options) if isinstance(value, str) else None)
        return False

    def require_line(self, path: str, value) -> None:
        if not is_number(value) or value < 1:
            self.add(path, f"expected a line number from 1 but found {quoted(value)}", "Set an integer from 1 or remove the key.")

    def require_flag(self, path: str, value) -> None:
        if not isinstance(value, bool):
            self.add(path, f"expected true or false but found {quoted(value)}", "Set true or remove the key.")


def is_package(problems: Problems, element_id) -> bool:
    return kind_of(problems, element_id) == "package"


def kind_of(problems: Problems, element_id) -> str:
    element = problems.elements.get(element_id) if isinstance(element_id, str) else None
    kind = element.get("kind") if isinstance(element, dict) else None
    return kind if kind in ELEMENT_KINDS else "malformed element"


def ids_of_kinds(problems: Problems, kinds: list[str]):
    return (element_id for element_id in problems.elements if kind_of(problems, element_id) in kinds)


def check_params(problems: Problems, path: str, params) -> None:
    if not problems.require_list(path, params):
        return
    for index, param in enumerate(params):
        param_path = f"{path}[{index}]"
        if problems.require_dict(param_path, param):
            problems.unknown_keys(param_path, param, ["name", "type"])
            problems.require_string(f"{param_path}.name", param.get("name"))
            if "type" not in param:
                problems.add(f"{param_path}.type", "the key is missing", "Set the type, or use an empty string for an untyped parameter.")
            else:
                problems.require_string(f"{param_path}.type", param["type"], required=False)


def check_member(problems: Problems, path: str, member, owner_kind, owner_source) -> None:
    if not problems.require_dict(path, member):
        return
    problems.unknown_keys(path, member, MEMBER_KEYS)
    kind = member.get("kind")
    problems.require_choice(f"{path}.kind", kind, MEMBER_KINDS)
    if kind == "literal" and owner_kind != "enum":
        problems.add(f"{path}.kind", "a literal is an enum value", "Use field or method, or move the literal to an enum.")
    problems.require_string(f"{path}.name", member.get("name"))
    if "type" in member:
        problems.require_string(f"{path}.type", member["type"], required=False)
    if kind == "method" or "params" in member:
        if "params" not in member:
            problems.add(f"{path}.params", "a method needs params", "Add a list of {\"name\", \"type\"} objects, empty when there are none.")
        else:
            check_params(problems, f"{path}.params", member["params"])
    if "visibility" in member:
        problems.require_choice(f"{path}.visibility", member["visibility"], VISIBILITIES)
    for flag in ("static", "abstract"):
        if flag in member:
            problems.require_flag(f"{path}.{flag}", member[flag])
    if "hidden" in member:
        problems.require_choice(f"{path}.hidden", member["hidden"], MEMBER_HIDDEN)
    if "path" in member:
        check_source_override(problems, f"{path}.path", member["path"], owner_source)
    if "line" in member:
        problems.require_line(f"{path}.line", member["line"])


def check_parent(problems: Problems, element_id: str, path: str, element: dict, expected) -> bool:
    requires_package = element.get("kind") in CLASSIFIER_KINDS and element.get("language") != "csharp"
    fix = "Set the id of the enclosing package." if requires_package else "Set the id of the enclosing package, or null at the top."
    if expected is not UNKNOWN_PARENT:
        fix = f"Set it to {quoted(expected)}."
    if "parent" not in element:
        problems.add(path, "the key is missing", fix)
        return False
    parent = element["parent"]
    candidates = (candidate for candidate in ids_of_kinds(problems, ["package"]) if candidate != element_id)
    if expected is not UNKNOWN_PARENT:
        candidates = (expected,) if expected is not None else ()
    if parent is not None and (not isinstance(parent, str) or parent not in problems.elements):
        problems.missing_id(path, parent, fix, candidates)
    elif parent is not None and not is_package(problems, parent):
        kind = kind_of(problems, parent)
        problems.add(path, f"{quoted(parent)} is a {kind}, not a package", fix, problems.closest(parent, candidates))
    elif expected is not UNKNOWN_PARENT and parent != expected:
        problems.add(path, f"the enclosing package is {quoted(expected)}", fix)
    elif parent is None and requires_package:
        problems.add(path, "only classifiers in the C# global namespace can have a null parent", fix)
    else:
        return True
    return False


def check_parent_cycles(problems: Problems) -> None:
    for element_id, element in problems.elements.items():
        if not isinstance(element, dict):
            continue
        seen = {element_id}
        parent = element.get("parent")
        while isinstance(parent, str) and isinstance(problems.elements.get(parent), dict):
            if parent in seen:
                problems.add(f"facts.elements[{quoted(element_id)}].parent", f"the parents loop back through {quoted(parent)}", "Set a parent chain that ends at null.")
                break
            seen.add(parent)
            parent = problems.elements[parent].get("parent")


def check_source_path(problems: Problems, path: str, value, *, directory_allowed: bool = False) -> bool:
    if not problems.require_string(path, value):
        return False
    normalized = normpath(value)
    if value.startswith("/") or "\\" in value or "\0" in value or re.match(r"^[a-zA-Z]:/", value) or normalized == ".." or normalized.startswith("../"):
        problems.add(path, f"{quoted(value)} is not a repository-relative path with forward slashes", "Use a path from the repository root with forward slashes.")
        return False
    if normalized == "." and not directory_allowed:
        problems.add(path, f"{quoted(value)} resolves to the repository directory", "Use the path of the source file.")
        return False
    return True


def check_source_override(problems: Problems, path: str, value, default) -> None:
    if check_source_path(problems, path, value) and isinstance(default, str) and normpath(value) == normpath(default):
        problems.add(path, "the path repeats the element's source file", "Remove the override; set it only for a declaration in a different file.")


def prefixes(element_id: str):
    prefix = element_id.rpartition(".")[0]
    while prefix:
        yield prefix
        prefix = prefix.rpartition(".")[0]


def namespace_ids(problems: Problems) -> set[str]:
    namespaces = set()
    for element_id, element in problems.elements.items():
        if not isinstance(element, dict) or element.get("language") != "csharp":
            continue
        if element.get("kind") == "package":
            namespaces.add(element_id)
        for prefix in prefixes(element_id):
            if is_package(problems, prefix) and problems.elements[prefix].get("language") in (None, "csharp"):
                namespaces.add(prefix)
    for element_id in sorted(problems.elements):
        prefix, _, name = element_id.rpartition(".")
        if prefix in namespaces and is_package(problems, element_id):
            element = problems.elements[element_id]
            if element.get("language") is None and element.get("name") == name:
                namespaces.add(element_id)
    return namespaces


def web_index(source: str) -> bool:
    return basename(source).lower() in ("index.ts", "index.js")


def web_collision_id_matches(element_id: str, base_id: str, extension: str = "") -> bool:
    base = re.escape(base_id)
    if extension:
        base += f"(?:{re.escape(extension)})?"
    return re.fullmatch(f"{base}(?:{WEB_ID_SUFFIX})?", element_id) is not None


def element_language(element: dict):
    language, source = element.get("language"), element.get("path")
    if language is None and element["kind"] == "package" and isinstance(source, str):
        return SOURCE_LANGUAGES.get(splitext(normpath(source))[1].lower())
    return language


def python_package_id(location: str) -> str:
    return "__init__" if location == "." else location.replace("/", ".")


def module_id_from_key(element_id: str, kind: str, language: str, candidates: set[str]) -> str | None:
    if kind == "utility":
        key = re.sub(f"{WEB_ID_SUFFIX}$", "", element_id) if language in WEB_LANGUAGES else element_id
        module_id, suffix, tail = key.rpartition(":utility")
        return module_id if suffix and not tail and module_id in candidates else None
    return next((prefix for prefix in prefixes(element_id) if prefix in candidates), None)


def matches_directory_alias(element_id: str, kind: str, language: str, source: str, directories: set[str]) -> bool:
    for package_id in directories:
        prefix = package_prefix(package_id, language)
        if language == "vue" and kind != "utility":
            stem, extension = splitext(basename(source))
            if web_collision_id_matches(element_id, prefix + stem, extension):
                return True
        if language in WEB_LANGUAGES and web_index(source):
            alias = re.escape(prefix + basename(source))
            tail = f":utility(?:{WEB_ID_SUFFIX})?" if kind == "utility" else r"\..+"
            if re.fullmatch(f"{alias}(?:{WEB_ID_SUFFIX})?{tail}", element_id):
                return True
    return False


class SourcePackages:
    def __init__(self, elements: dict):
        self.elements = elements
        self.by_path: dict[str, set[str]] = {}
        self.pathless: dict[str, set[str]] = {}
        self.declarations: dict[tuple[str, str], dict[str, str]] = {}
        self.folders: set[str] = set()
        for element_id, element in self.elements.items():
            if not isinstance(element, dict):
                continue
            kind, language, path = element.get("kind"), element.get("language"), element.get("path")
            source = normpath(path) if isinstance(path, str) and path else None
            if source and language != "csharp":
                folder = dirname(source)
                while folder and folder not in self.folders:
                    self.folders.add(folder)
                    folder = dirname(folder)
            if kind == "package":
                if source is not None:
                    self.by_path.setdefault(source, set()).add(element_id)
                else:
                    stem = re.sub(f"{WEB_ID_SUFFIX}$", "", element_id)
                    self.pathless.setdefault(stem, set()).add(element_id)
                    self.pathless.setdefault(element_id, set()).add(element_id)
            elif kind in CLASSIFIER_KINDS and language in MODULE_LANGUAGES and source:
                self.declarations.setdefault((language, source), {})[element_id] = kind
        self.classifier_parents = self.parents()

    def directories(self, language: str, source: str) -> set[str]:
        folder = dirname(source)
        if not folder:
            if language in WEB_LANGUAGES and (language == "vue" or web_index(source)):
                return {"."} & (self.by_path.get(".", set()) | self.pathless.get(".", set()))
            if language == "python" and source == "__init__.py":
                return {"__init__"} & (self.by_path.get(".", set()) | self.pathless.get("__init__", set()))
            return set()
        directories = self.by_path.get(folder, set()) | self.pathless.get(folder.replace("/", "."), set())
        if language == "python":
            directories.update(self.by_path.get(f"{folder}.py", ()))
            directories.update(self.by_path.get(f"{folder}/__init__.py", ()))
            if folder == "__init__" and "__init__" in self.by_path.get(".", ()):
                directories.add("__init__")
        return directories

    def python_package_location(self, source: str) -> str:
        if source in self.folders:
            return source
        if basename(source) == "__init__.py":
            return dirname(source) or "."
        stem, extension = splitext(source)
        return stem if extension.lower() == ".py" else source

    def package_location(self, language, source: str) -> str:
        source = normpath(source)
        if language == "python":
            return self.python_package_location(source)
        return source

    def package_parent(self, element_id: str, element: dict, source: str):
        language = element_language(element) or "python"
        location = self.package_location(language, source)
        if not dirname(location):
            return None
        directories = self.directories(language, location) - {element_id}
        return next(iter(directories)) if len(directories) == 1 else UNKNOWN_PARENT

    def package_name(self, element: dict) -> str | None:
        source = element.get("path")
        if element_language(element) != "python" or not isinstance(source, str) or not source:
            return None
        location = self.package_location("python", source)
        return "__init__" if location == "." else basename(location)

    def source_modules(self, language: str, source: str) -> set[str]:
        recorded = self.by_path.get(source, set())
        if recorded or language != "python":
            return recorded
        module_id = python_package_id(self.python_package_location(source))
        package = self.elements.get(module_id)
        if not isinstance(package, dict) or package.get("kind") != "package" or element_language(package) not in (None, "python"):
            return set()
        if "path" not in package:
            return {module_id}
        path = package["path"]
        if isinstance(path, str) and path and python_package_id(self.package_location("python", path)) == module_id:
            return {module_id}
        return set()

    def pathless_modules(self, language: str, source: str, directories: set[str]) -> set[str]:
        if language == "python" and basename(source) == "__init__.py":
            return set()
        stem, extension = splitext(source)
        bases = {stem.replace("/", ".")}
        bases.update(package_prefix(package_id, language) + basename(stem) for package_id in directories)
        if language in WEB_LANGUAGES:
            bases.update(base + extension for base in tuple(bases))
        modules = set().union(*(self.pathless.get(base, ()) for base in bases))
        if stem in self.folders and language in WEB_LANGUAGES and not self.by_path.get(stem):
            possible_directories = self.pathless.get(stem.replace("/", "."), set())
            if len(possible_directories) == 1:
                modules.difference_update(possible_directories)
        return {module for module in modules if self.elements[module].get("language") in (None, language)}

    def declaration_matches(self, element_id: str, package_id: str, language: str) -> bool:
        element = self.elements[element_id]
        name = element.get("name")
        if element.get("parent") != package_id or not isinstance(name, str) or not name:
            return False
        if element["kind"] == "utility":
            if name != self.elements[package_id].get("name"):
                return False
            expected_id = f"{package_id}:utility"
        else:
            expected_id = package_prefix(package_id, language) + name
        return element_id == expected_id or (
            language in WEB_LANGUAGES and web_id_matches(element_id, package_id, element, expected_id)
        )

    def qualified_modules(
        self, language: str, declarations: dict[str, str], directories: set[str],
        candidates: set[str], directory_aliases: set[str],
    ) -> set[str]:
        modules = set()
        directory_declared = False
        module_declared = False
        for element_id, kind in declarations.items():
            module = module_id_from_key(element_id, kind, language, candidates)
            if module is None and not directory_declared:
                directory_declared = any(
                    self.declaration_matches(element_id, directory, language) for directory in directories
                )
            elif module is not None and element_id not in directory_aliases:
                modules.add(module)
                module_declared = module_declared or self.declaration_matches(element_id, module, language)
        return set() if directory_declared and not module_declared else modules

    def parents(self) -> dict[str, str]:
        source_candidates = {}
        possible_sources = {}
        for language, source in self.declarations:
            directories = self.directories(language, source)
            from_source = self.source_modules(language, source)
            candidates = self.pathless_modules(language, source, directories) if not from_source else set()
            source_candidates[language, source] = directories, from_source, candidates
            for candidate in candidates:
                possible_sources.setdefault(candidate, set()).add(source)

        evidence = {}
        confirmed_sources = {}
        for (language, source), declarations in self.declarations.items():
            directories, from_source, candidates = source_candidates[language, source]
            modules = from_source
            directory_aliases = set()
            if candidates:
                directory_aliases = {
                    element_id for element_id, kind in declarations.items()
                    if matches_directory_alias(element_id, kind, language, source, directories)
                }
                directory_index = directories and language in WEB_LANGUAGES and web_index(source)
                if len(candidates) == 1 and not directory_aliases and not directory_index:
                    candidate, = candidates
                    if possible_sources[candidate] == {source}:
                        modules = candidates
                if not modules:
                    modules = self.qualified_modules(language, declarations, directories, candidates, directory_aliases)
            evidence[language, source] = directories, modules, directory_aliases, bool(from_source)
            if len(modules) == 1:
                package_id = next(iter(modules))
                confirmed_sources.setdefault(package_id, set()).add(source)

        parents = {}
        for (language, source), declarations in self.declarations.items():
            directories, modules, directory_aliases, source_known = evidence[language, source]
            if modules and not source_known:
                unclaimed = {package_id for package_id in modules if not (confirmed_sources.get(package_id, set()) - {source})}
                if not unclaimed:
                    continue
                modules = unclaimed
            candidates = modules or directories
            if len(candidates) == 1:
                parent = next(iter(candidates))
                for element_id in declarations:
                    if modules or element_id not in directory_aliases:
                        parents[element_id] = parent
        return parents


def enclosing_package(problems: Problems, element_id: str, element: dict):
    language, kind = element_language(element), element["kind"]
    if language == "csharp" or element_id in problems.namespaces:
        candidates = list(prefixes(element_id))
        for candidate in candidates:
            if candidate in problems.namespaces:
                return candidate
        if "." not in element_id or element_id == element.get("name"):
            return None
        for candidate in candidates:
            if kind_of(problems, candidate) in CLASSIFIER_KINDS:
                outer = problems.elements[candidate]
                if outer.get("language") == "csharp" and "parent" in outer and outer["parent"] is None:
                    return None
        return UNKNOWN_PARENT

    if kind != "package":
        return problems.sources.classifier_parents.get(element_id, UNKNOWN_PARENT)

    source = element.get("path")
    if not isinstance(source, str) or not source:
        prefix = element_id.rpartition(".")[0]
        name = element.get("name")
        if isinstance(name, str) and name and is_package(problems, prefix) and element_id == f"{prefix}.{name}":
            return prefix
        return UNKNOWN_PARENT
    return problems.sources.package_parent(element_id, element, source)


def package_prefix(parent: str | None, language) -> str:
    return f"{parent}." if parent is not None and (parent != "." or language not in WEB_LANGUAGES) else ""


def web_id_matches(element_id: str, parent: str | None, element: dict, expected_id: str) -> bool:
    kind, name, language = element["kind"], element["name"], element_language(element)
    source = element.get("path")
    if not isinstance(source, str):
        if kind != "package":
            return False
        unsuffixed_id = re.sub(f"{WEB_ID_SUFFIX}$", "", element_id)
        extension = splitext(unsuffixed_id)[1]
        extension_language = SOURCE_LANGUAGES.get(extension.lower())
        if extension_language not in WEB_LANGUAGES or language not in (None, extension_language):
            extension = ""
        return web_collision_id_matches(element_id, expected_id, extension)

    source = normpath(source)
    extension = splitext(source)[1] if kind == "package" or language == "vue" else ""
    if web_collision_id_matches(element_id, expected_id, extension):
        return True
    if not web_index(source):
        return False
    index_id = re.escape(package_prefix(parent, language) + basename(source))
    tail = ":utility" if kind == "utility" else f".{name}"
    return re.fullmatch(f"{index_id}(?:{WEB_ID_SUFFIX})?{re.escape(tail)}(?:{WEB_ID_SUFFIX})?", element_id) is not None


def check_qualified_id(problems: Problems, path: str, element_id: str, element: dict, parent, known_enclosure: bool) -> None:
    language, kind, name = element_language(element), element["kind"], element["name"]
    source = element.get("path")
    root_package = kind == "package" and parent is None
    if (
        root_package and element_id == "." and language in (None, *WEB_LANGUAGES)
        and (source is None or isinstance(source, str) and normpath(source) == ".")
    ):
        return
    source_name = problems.sources.package_name(element) if kind == "package" else None
    if source_name is not None and source_name != name:
        problems.add(f"{path}.name", "the package name must match its source", f"Set it to {quoted(source_name)}.")
    module_utility = kind == "utility" and language in MODULE_LANGUAGES
    prefix = package_prefix(parent, language)
    expected_id = f"{parent}:utility" if module_utility else prefix + (source_name or name)
    if module_utility and is_package(problems, parent):
        module_name = problems.elements[parent].get("name")
        if isinstance(module_name, str) and module_name and name != module_name:
            problems.add(f"{path}.name", "a module utility must use its module's name", f"Set it to {quoted(module_name)}.")
    pathless_package = kind == "package" and language is None and "path" not in element and element_id not in problems.namespaces
    if element_id == expected_id or (
        (language in WEB_LANGUAGES or pathless_package)
        and ("path" in element or expected_id in problems.elements)
        and web_id_matches(element_id, parent, element, expected_id)
    ):
        return
    if known_enclosure and not root_package and source_name is None and not module_utility and element_id.startswith(prefix):
        expected_name = element_id.removeprefix(prefix)
        problems.add(f"{path}.name", "the name must be relative to its enclosing package", f"Set it to {quoted(expected_name)}.")
    else:
        problem = "a module utility id must be its module id followed by :utility" if module_utility else "the element id must be its qualified name"
        problems.add(path, problem, f"Rename the key to {quoted(expected_id)} and update its references.")


def check_element(problems: Problems, element_id: str, element) -> None:
    path = f"facts.elements[{quoted(element_id)}]"
    if not element_id.strip():
        problems.add(path, "the element id is blank", "Use the element's qualified name as the key and update references to it.")
    if not problems.require_dict(path, element):
        return
    problems.unknown_keys(path, element, ELEMENT_KEYS)
    kind = element.get("kind")
    problems.require_choice(f"{path}.kind", kind, ELEMENT_KINDS)
    name = element.get("name")
    valid_name = problems.require_string(f"{path}.name", name)
    expected = enclosing_package(problems, element_id, element) if kind in ELEMENT_KINDS else UNKNOWN_PARENT
    valid_parent = check_parent(problems, element_id, f"{path}.parent", element, expected)
    if valid_name and kind in ELEMENT_KINDS and (valid_parent or expected is not UNKNOWN_PARENT):
        parent = element.get("parent") if expected is UNKNOWN_PARENT else expected
        check_qualified_id(problems, path, element_id, element, parent, expected is not UNKNOWN_PARENT)
    classifier = kind in CLASSIFIER_KINDS
    for key in ("language", "path"):
        if key in element or classifier:
            if key not in element:
                problems.add(f"{path}.{key}", "a classifier needs this key", "Add it.")
            elif key == "language":
                problems.require_choice(f"{path}.language", element["language"], LANGUAGES)
            else:
                check_source_path(problems, f"{path}.path", element["path"], directory_allowed=kind == "package")
    if "line" in element:
        problems.require_line(f"{path}.line", element["line"])
    if "stereotypes" in element:
        stereotypes = element["stereotypes"]
        if problems.require_list(f"{path}.stereotypes", stereotypes):
            for index, stereotype in enumerate(stereotypes):
                problems.require_string(f"{path}.stereotypes[{index}]", stereotype)
    if "abstract" in element:
        problems.require_flag(f"{path}.abstract", element["abstract"])
    if "doc" in element:
        problems.require_string(f"{path}.doc", element["doc"], required=False)
    if "hidden" in element:
        problems.require_choice(f"{path}.hidden", element["hidden"], ELEMENT_HIDDEN)
    if "members" in element:
        if kind == "package":
            problems.add(f"{path}.members", "packages cannot have members", "Remove the key and put the members on a classifier.")
        elif problems.require_list(f"{path}.members", element["members"]):
            for index, member in enumerate(element["members"]):
                check_member(problems, f"{path}.members[{index}]", member, kind, element.get("path"))


def check_relationship(problems: Problems, path: str, relationship, fix_ends: str) -> None:
    if not problems.require_dict(path, relationship):
        return
    is_link = path.startswith("overlay")
    problems.unknown_keys(path, relationship, LINK_KEYS if is_link else RELATIONSHIP_KEYS)
    kind = relationship.get("kind")
    valid_kind = problems.require_choice(f"{path}.kind", kind, RELATIONSHIP_KINDS)
    source, target = relationship.get("from"), relationship.get("to")
    target_kind = kind_of(problems, target)
    source_kinds, target_kinds = ELEMENT_KINDS, ELEMENT_KINDS
    if valid_kind and not is_link:
        source_kinds, target_kinds = fact_endpoint_kinds(problems, kind, source)
        if kind == "generalization" and target_kind in GENERALIZATION_BASE_KINDS and target_kind != "class":
            source_kinds = [candidate for candidate in source_kinds if target_kind in GENERALIZATION_BASE_KINDS[candidate]]
    for end, kinds in (("from", source_kinds), ("to", target_kinds)):
        endpoint = f"{path}.{end}"
        if end not in relationship:
            problems.add(endpoint, "the key is missing", "Set the id of an existing element.")
        elif not isinstance(relationship[end], str) or relationship[end] not in problems.elements:
            problems.missing_id(endpoint, relationship[end], fix_ends, ids_of_kinds(problems, kinds))
    if "label" in relationship:
        problems.require_string(f"{path}.label", relationship["label"], required=False)
    if not is_link:
        if "multiplicity" in relationship:
            problems.require_choice(f"{path}.multiplicity", relationship["multiplicity"], MULTIPLICITIES)
        if "path" in relationship:
            owner = problems.elements.get(source) if isinstance(source, str) else None
            owner_source = owner.get("path") if isinstance(owner, dict) else None
            check_source_override(problems, f"{path}.path", relationship["path"], owner_source)
        if "line" in relationship:
            problems.require_line(f"{path}.line", relationship["line"])


def fact_endpoint_kinds(problems: Problems, kind: str, source) -> tuple[list[str], list[str]]:
    owner = problems.elements.get(source) if isinstance(source, str) else None
    web_source = isinstance(owner, dict) and owner.get("language") in WEB_LANGUAGES
    if kind == "generalization":
        source_kinds = list(GENERALIZATION_BASE_KINDS)
        source_kind = kind_of(problems, source)
        target_kinds = GENERALIZATION_BASE_KINDS.get(source_kind, source_kinds)
        return source_kinds, [*target_kinds, "class"] if web_source and source_kind == "interface" else target_kinds
    if kind == "realization":
        return ["class", "struct", "record"], ["interface", "class"] if web_source else ["interface"]
    if kind == "dependency":
        return ELEMENT_KINDS, ELEMENT_KINDS
    return CLASSIFIER_KINDS, CLASSIFIER_KINDS


def check_fact_endpoint_kinds(problems: Problems, path: str, kind: str, source, target) -> None:
    source_kind = kind_of(problems, source)
    target_kind = kind_of(problems, target)
    source_kinds, target_kinds = fact_endpoint_kinds(problems, kind, source)
    for end, element_id, actual, allowed in (
        ("from", source, source_kind, source_kinds),
        ("to", target, target_kind, target_kinds),
    ):
        if actual in ELEMENT_KINDS and actual not in allowed:
            problems.add(
                f"{path}.{end}",
                f"{kind} requires an element of kind {one_of(allowed)}, but {quoted(element_id)} has kind {quoted(actual)}",
                "Use an element id of an allowed kind or remove the relationship.",
                problems.closest(element_id, ids_of_kinds(problems, allowed)),
            )


def check_fact_relationships(problems: Problems, relationships: list) -> None:
    seen = {}
    stronger = {}
    dependencies = []
    for index, relationship in enumerate(relationships):
        path = f"facts.relationships[{index}]"
        check_relationship(problems, path, relationship, "Fix the id or remove the relationship.")
        if not isinstance(relationship, dict):
            continue
        source, target = relationship.get("from"), relationship.get("to")
        kind, label = relationship.get("kind"), relationship.get("label")
        if kind not in RELATIONSHIP_KINDS:
            continue
        check_fact_endpoint_kinds(problems, path, kind, source, target)
        if not all(isinstance(end, str) and end in problems.elements for end in (source, target)):
            continue
        if label is not None and not isinstance(label, str):
            continue
        pair = (source, target)
        key = (pair, kind, label)
        if key in seen:
            problems.add(path, f"duplicates the endpoints, kind and label of {seen[key]}", "Remove this duplicate relationship.")
            continue
        seen[key] = path
        if kind == "dependency":
            dependencies.append((pair, path))
        else:
            stronger.setdefault(pair, path)

    for pair, path in dependencies:
        if pair in stronger:
            problems.add(path, f"{stronger[pair]} already joins these endpoints with a stronger relationship", "Remove this dependency.")


def check_facts(problems: Problems, facts) -> None:
    if not problems.require_dict("facts", facts):
        return
    problems.unknown_keys("facts", facts, FACTS_KEYS)
    if "extracted" in facts:
        problems.require_string("facts.extracted", facts["extracted"])
    for key in ("files", "skipped"):
        path = f"facts.{key}"
        if key in facts and problems.require_dict(path, facts[key]):
            for language, count in facts[key].items():
                if not is_number(count) or count < 0:
                    problems.add(f"{path}[{quoted(language)}]", f"expected a file count but found {quoted(count)}", "Set a non-negative integer.")
    elements = facts.get("elements")
    if not problems.require_dict("facts.elements", elements):
        elements = {}
    problems.elements = elements
    problems.namespaces = namespace_ids(problems)
    problems.sources = SourcePackages(elements)
    for element_id, element in elements.items():
        check_element(problems, element_id, element)
    check_parent_cycles(problems)
    relationships = facts.get("relationships")
    if problems.require_list("facts.relationships", relationships):
        check_fact_relationships(problems, relationships)


def check_role_text(problems: Problems, path: str, role) -> None:
    if not isinstance(role, str):
        problems.add(path, f"expected a one line string but found {quoted(role)}", "Write the role as one line of text.")
    elif role and role.splitlines() != [role]:
        problems.add(path, "the role has more than one line", "Write the role as one line of text.")
    elif len(role) > MAX_ROLE_LENGTH:
        problems.add(path, f"the role has {len(role)} characters, over the limit of {MAX_ROLE_LENGTH}", f"Shorten it to {MAX_ROLE_LENGTH} characters or fewer.")


def check_components(problems: Problems, components) -> None:
    if not problems.require_list("overlay.components", components):
        return
    first_owner: dict[str, int] = {}
    seen_ids: dict[str, int] = {}
    for index, component in enumerate(components):
        path = f"overlay.components[{index}]"
        if not problems.require_dict(path, component):
            continue
        problems.unknown_keys(path, component, COMPONENT_KEYS)
        component_id = component.get("id")
        if problems.require_string(f"{path}.id", component_id):
            if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", component_id):
                problems.add(f"{path}.id", f"{quoted(component_id)} is not a slug", "Use lowercase letters and digits, separated by single hyphens if needed.")
            if component_id in seen_ids:
                problems.add(f"{path}.id", f"{quoted(component_id)} is already the id of overlay.components[{seen_ids[component_id]}]", "Give each component its own short slug.")
            else:
                seen_ids[component_id] = index
                problems.component_ids.add(component_id)
        problems.require_string(f"{path}.name", component.get("name"))
        if "role" in component:
            check_role_text(problems, f"{path}.role", component["role"])
        packages = component.get("packages")
        if not problems.require_list(f"{path}.packages", packages):
            continue
        first_parent_package = None
        for position, package_id in enumerate(packages):
            package_path = f"{path}.packages[{position}]"
            if not isinstance(package_id, str) or package_id not in problems.elements:
                problems.missing_id(package_path, package_id, "Fix the id or remove it from the component.", ids_of_kinds(problems, ["package"]))
                continue
            if not is_package(problems, package_id):
                kind = kind_of(problems, package_id)
                suggestion = problems.closest(package_id, ids_of_kinds(problems, ["package"]))
                problems.add(package_path, f"{quoted(package_id)} is a {kind}, not a package", "List packages only.", suggestion)
                continue
            owner = first_owner.setdefault(package_id, index)
            if owner != index:
                problems.add(package_path, f"{quoted(package_id)} already belongs to overlay.components[{owner}]", "Keep a package in one component only.")
            parent = problems.elements[package_id].get("parent")
            if first_parent_package is None:
                first_parent_package = (package_id, parent)
            elif parent != first_parent_package[1]:
                problems.add(
                    package_path,
                    f"{quoted(package_id)} has parent {quoted(parent)} but {quoted(first_parent_package[0])} has parent {quoted(first_parent_package[1])}",
                    "Group only sibling packages that share one parent.",
                )


def check_roles(problems: Problems, roles) -> None:
    if not problems.require_dict("overlay.roles", roles):
        return
    known = problems.elements.keys() | problems.component_ids
    for key, role in roles.items():
        path = f"overlay.roles[{quoted(key)}]"
        if key not in known:
            problems.missing_id(path, key, "Fix the key or remove the entry.", known)
        check_role_text(problems, path, role)


def check_links(problems: Problems, links) -> None:
    if not problems.require_list("overlay.links", links):
        return
    for index, link in enumerate(links):
        check_relationship(problems, f"overlay.links[{index}]", link, "Fix the id or remove the link.")


def check_hidden(problems: Problems, hidden, *, allow_gone: bool = False) -> None:
    if not problems.require_list("overlay.hidden", hidden):
        return
    for index, element_id in enumerate(hidden):
        if not isinstance(element_id, str) or (not allow_gone and element_id not in problems.elements):
            problems.missing_id(f"overlay.hidden[{index}]", element_id, "Fix the id or remove it from the list.")


def check_layout(problems: Problems, layout) -> None:
    if not problems.require_dict("overlay.layout", layout):
        return
    problems.unknown_keys("overlay.layout", layout, LAYOUT_KEYS)
    if "direction" in layout:
        problems.require_choice("overlay.layout.direction", layout["direction"], DIRECTIONS)
    if "packages" not in layout:
        return
    packages = layout["packages"]
    if not problems.require_dict("overlay.layout.packages", packages):
        return
    for package_id, hint in packages.items():
        path = f"overlay.layout.packages[{quoted(package_id)}]"
        if package_id not in problems.elements:
            problems.missing_id(path, package_id, "Fix the key or remove the entry.", ids_of_kinds(problems, ["package"]))
        elif not is_package(problems, package_id):
            suggestion = problems.closest(package_id, ids_of_kinds(problems, ["package"]))
            problems.add(path, f"{quoted(package_id)} is not a package", "Hint layout for packages only.", suggestion)
        if problems.require_dict(path, hint):
            problems.unknown_keys(path, hint, PACKAGE_LAYOUT_KEYS)
            if "direction" in hint:
                problems.require_choice(f"{path}.direction", hint["direction"], DIRECTIONS)


def check_basis(problems: Problems, basis) -> None:
    if not problems.require_dict("overlay.basis", basis):
        return
    for key, value in basis.items():
        if not isinstance(value, str):
            problems.add(f"overlay.basis[{quoted(key)}]", f"expected a hash string but found {quoted(value)}", "Remove the entry; plat rewrites it on the next enrich.")


def check_overlay(problems: Problems, overlay) -> None:
    problems.unknown_keys("overlay", overlay, OVERLAY_KEYS)
    if "components" in overlay:
        check_components(problems, overlay["components"])
    if "roles" in overlay:
        check_roles(problems, overlay["roles"])
    if "links" in overlay:
        check_links(problems, overlay["links"])
    if "hidden" in overlay:
        check_hidden(problems, overlay["hidden"])
    if "layout" in overlay:
        check_layout(problems, overlay["layout"])
    if "basis" in overlay:
        check_basis(problems, overlay["basis"])


def check_base_model(model) -> Problems:
    problems = Problems()
    if not isinstance(model, dict):
        problems.add("$", f"expected an object but found {quoted(model)}", "Write the model as one JSON object with format, facts and overlay.")
        return problems
    problems.unknown_keys("", model, MODEL_KEYS)
    if model.get("format") != store.FORMAT:
        problems.add("format", f"expected {quoted(store.FORMAT)} but found {quoted(model.get('format'))}", f"Set it to {quoted(store.FORMAT)}.")
    check_facts(problems, model.get("facts"))
    if "overlay" in model:
        problems.require_dict("overlay", model["overlay"])
    else:
        problems.add("overlay", "the key is missing", 'Add "overlay": {}.')
    return problems


def errors(model) -> list[str]:
    problems = check_base_model(model)
    if isinstance(model, dict) and isinstance(model.get("overlay"), dict):
        check_overlay(problems, model["overlay"])
    return problems.found


def counts_line(model: dict) -> str:
    facts, overlay = model["facts"], model["overlay"]
    parts = [
        f"{len(facts.get('elements', {}))} elements",
        f"{len(facts.get('relationships', []))} relationships",
        f"overlay {len(overlay.get('components', []))} components, {len(overlay.get('roles', {}))} roles, "
        f"{len(overlay.get('links', []))} links, {len(overlay.get('hidden', []))} hidden",
    ]
    return "ok: " + ", ".join(parts)


def load_model(root: Path):
    path = store.model_path(root)
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as broken:
        raise ValueError(f"{path}: not valid JSON at line {broken.lineno} column {broken.colno}: {broken.msg}; Fix the syntax or run plat extract.") from broken
    except UnicodeDecodeError as broken:
        raise ValueError(f"{path}: invalid UTF-8 at byte {broken.start}; Save the model as UTF-8 or run plat extract.") from broken
    except OSError as broken:
        raise ValueError(f"{path}: {broken.strerror}; Make the model readable or run plat extract.") from broken


def print_errors(found: list[str], *, file=None) -> int:
    for line in found[:MAX_SHOWN]:
        print(line, file=file)
    if len(found) > MAX_SHOWN:
        print(f"... and {len(found) - MAX_SHOWN} more errors", file=file)
    return 1


def run(root: Path) -> int:
    try:
        model = load_model(root)
    except ValueError as broken:
        print(broken)
        return 1
    found = errors(model)
    if found:
        return print_errors(found)
    print(counts_line(model))
    return 0
