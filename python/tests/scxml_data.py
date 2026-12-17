"""Isolated ECMAScript datamodel for the pinned SCION fixtures."""

import json
import re
import xml.etree.ElementTree as ET

import quickjs

SCXML = "http://www.w3.org/TR/scxml/#SCXMLEventProcessor"
HTTP = "http://www.w3.org/TR/scxml/#BasicHTTPEventProcessor"
SYSTEM = {"_sessionid", "_event", "_name", "_ioprocessors"}


class ProcessorError(Exception):
    """An SCXML operation failed during execution."""


def parse_xml(text):
    root = ET.fromstring(text)
    for el in root.iter():
        el.tag = el.tag.removeprefix("{http://www.w3.org/2005/07/scxml}")
    return root


def xml_value(el):
    return {"$tag": el.tag, "attrs": el.attrib, "children": [xml_value(child) for child in el]}


def literal(text):
    text = text.strip()
    if text.startswith("<"):
        return xml_value(parse_xml(text))
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return " ".join(text.split())


class DataModel:
    def __init__(self, directory, name, session, http):
        self.directory = directory
        self.js = quickjs.Context()
        self.js.set_memory_limit(16 * 1024 * 1024)
        self.js.set_time_limit(0.25)
        self.location = "#_scxml_" + session
        processor = {"location": self.location}
        self.set(
            "_ioprocessors", {SCXML: processor, "scxml": processor, "basichttp": {"location": http}}
        )
        self.set("_sessionid", session)
        self.set("_name", name)
        self.js.eval("""
            var _event;
            const activeStates = new Set();
            function In(id) { return activeStates.has(id); }
            function hydrate(value) {
              if (!value || !value.$tag) return value;
              value.getAttribute = key => value.attrs[key];
              value.getElementsByTagName = key => value.children.flatMap(child => [
                ...(child.$tag === key ? [child] : []), ...child.getElementsByTagName(key)
              ]);
              value.children.forEach(hydrate);
              return value;
            }
        """)

    def resource(self, src):
        name = src.removeprefix("file:")
        if not re.fullmatch(r"[\w.-]+\.(js|txt|scxml)", name):
            raise ValueError(f"Invalid fixture resource {src}")
        return (self.directory / name).read_text()

    def set(self, name, value):
        self.js.set(name, self.js.parse_json(json.dumps(value)))

    def evaluate(self, expr):
        result = self.js.eval("(" + expr.strip().removesuffix(";") + ")")
        if isinstance(result, quickjs.Object):
            return json.loads(result.json())
        return result

    def attr(self, el, name, default=None):
        if name + "expr" in el.attrib:
            return self.evaluate(el.get(name + "expr"))
        return el.get(name, default)

    def value(self, el):
        if "expr" in el.attrib:
            return self.evaluate(el.get("expr"))
        if "src" in el.attrib:
            return literal(self.resource(el.get("src")))
        if len(el):
            if el[0].tag == "scxml":
                return ET.tostring(el[0], encoding="unicode")
            return xml_value(el[0])
        return literal(el.text or "")

    def assign(self, el):
        name = el.get("id") if el.tag == "data" else el.get("location").strip()
        if name in SYSTEM:
            raise ProcessorError(f"Cannot assign {name}")
        if el.tag == "data":
            self.js.eval(f"var {name};")
            if (
                not len(el)
                and not (el.text or "").strip()
                and not {"expr", "src"} & el.attrib.keys()
            ):
                return
        expr = el.get("expr")
        if expr is None:
            expr = "hydrate(" + json.dumps(self.value(el)) + ")"
        self.js.eval(f'"use strict"; {name} = ({expr.strip().removesuffix(";")});')

    def payload(self, el):
        content = el.find("content")
        return self.value(content) if content is not None else self.params(el)

    def params(self, el):
        data = {key: self.evaluate(key) for key in el.get("namelist", "").split()}
        for param in el.findall("param"):
            data[param.get("name")] = self.evaluate(param.get("expr", param.get("location")))
        return data or None

    def bind(self, event):
        name = event["type"]
        invoke = event.get("invokeid")
        kind = event.get("kind", "external")
        if name == "xstate.init":
            return
        if name == "xstate.done.state":
            name = "done.state." + event["stateId"]
            kind = "internal"
        elif name == "xstate.done.actor":
            invoke = event["actorId"]
            name = "done.invoke." + invoke
        data = {
            "name": name,
            "type": kind,
            "invokeid": invoke,
            "data": event.get("data", event.get("output")),
        }
        for key in ("sendid", "origin", "origintype"):
            data[key] = event.get(key)
        self.set("_event", data)
        self.js.eval("""
          for (const k of Object.keys(_event)) if (_event[k] === null) _event[k] = undefined;
          hydrate(_event.data);
        """)
        return name
