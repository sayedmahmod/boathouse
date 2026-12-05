#!/usr/bin/env python3
"""Offline example of the model-adapter wire protocol."""
import json
import sys

PROTOCOL = "lakehouse.model.v1"


def event(kind, **fields):
    print(json.dumps({"protocol": PROTOCOL, "type": kind, **fields}), flush=True)


def main():
    try:
        request = json.loads(sys.stdin.readline())
        if request["protocol"] != PROTOCOL or request["type"] != "generate":
            raise ValueError("Unsupported request")
        if request["model"] != "example-text":
            raise ValueError("The example supports only example-text")
        if not isinstance(request["prompt"], str):
            raise ValueError("The prompt must be text")
    except (ValueError, KeyError, TypeError) as error:
        event("error", message=str(error))
        return 2
    event("done", output=request["prompt"] or "OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
