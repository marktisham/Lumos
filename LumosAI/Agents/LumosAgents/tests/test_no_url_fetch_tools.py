"""Guards against giving the chat agents a tool that fetches arbitrary URLs.

Run with:  python3 -m unittest discover -s LumosAI/Agents/LumosAgents/tests
Uses only the standard library (parses the agent sources), so it runs without
the ADK installed.
"""
import ast
import pathlib
import unittest

AGENTS_DIR = pathlib.Path(__file__).resolve().parent.parent
# ADK tools that fetch a URL chosen by the model
URL_FETCH_TOOLS = {"url_context", "UrlContextTool", "load_web_page"}


def names_used(source: str) -> set:
    names = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, ast.Attribute):
            names.add(node.attr)
        elif isinstance(node, ast.alias):
            names.add(node.name.split(".")[-1])
    return names


class NoUrlFetchToolsTest(unittest.TestCase):
    def test_no_agent_imports_or_uses_a_url_fetch_tool(self):
        sources = sorted(AGENTS_DIR.glob("*Agent/**/*.py"))
        self.assertTrue(sources, "no agent sources found")
        for path in sources:
            used = names_used(path.read_text()) & URL_FETCH_TOOLS
            self.assertFalse(used, f"{path.relative_to(AGENTS_DIR)} uses {sorted(used)}")


if __name__ == "__main__":
    unittest.main()
