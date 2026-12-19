"""LangGraph

Choose LangGraph when nodes must run tools or models, stream results, combine parallel writes, and resume a conversation. Choose XState when the application must track which state accepts a particular event and test that decision independently of the work.

What changes in a port

- A StateGraph node (https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/langgraph/langgraph/graph/state.py#L135-L155) reads shared state and returns a partial update. A reducer can combine writes to one field. In the Python cases, each state waits for a node result. The transition handler decides where to go and explicitly updates context. For example, `plan-execute` appends completed steps and replaces the remaining plan.
- LangGraph schedules parallel work in steps (https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/langgraph/langgraph/pregel/main.py#L457-L484). Writes become visible at the next step. XState parallel regions can process the same event, but a port must specify how to collect results. In `tree-of-thoughts` a single event supplies the scores after a round of work.
- A LangGraph interrupt (https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/langgraph/langgraph/types.py#L976-L998) requires a checkpointer. Resuming restarts the interrupted node. With XState, model a waiting state and handle a reply event. Restoring a saved machine snapshot skips its entry handlers.

Sources and scope

The 20 cases translate the control flow of upstream tutorial notebooks. LangGraph archived its examples (https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/examples/README.md#L1-L9). For moved notebooks the links point to the original tutorial revision referenced by the archive (https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/examples/reflection/reflection.ipynb#L1-L17). Line ranges refer to notebook JSON. See the current workflow guide (https://docs.langchain.com/oss/python/langgraph/workflows-agents) for current LangGraph APIs.

The examples replay supplied decisions, scores, and tool outcomes. They exercise branching, loops, and selected context updates without calling model providers, executing tools, or reproducing LangGraph's scheduler and checkpoint storage.
"""
