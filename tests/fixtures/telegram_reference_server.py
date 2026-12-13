"""Give only the refused-token test an offline Telegram getMe response."""

from functools import partial

import httpx
from tests.support import desktop_reference_server

from yuki.gateway.providers import telegram

serve = desktop_reference_server.serve


def refuse(request: httpx.Request) -> httpx.Response:
    expected = "https://api.telegram.org/bot123456:yuki-e2e-refused-token/getMe"
    if request.method != "POST" or request.url != expected:
        raise AssertionError("Unexpected Telegram request in refused-token fixture")
    return httpx.Response(401, json={"ok": False, "error_code": 401, "description": "Unauthorized"})


async def serve_with_telegram(*args, **kwargs):
    async with httpx.AsyncClient(transport=httpx.MockTransport(refuse), trust_env=False) as client:
        telegram.TelegramClient = partial(telegram.TelegramClient, client=client)
        await serve(*args, **kwargs)


if __name__ == "__main__":
    desktop_reference_server.serve = serve_with_telegram
    desktop_reference_server.main()
