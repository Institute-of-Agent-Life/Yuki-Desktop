"""The reference server with a synthetic ChatGPT account; nothing here reaches OpenAI."""

from urllib.parse import parse_qs, urlsplit

from tests.integration.test_chatgpt_plan_e2e import _OpenAI
from tests.support import desktop_reference_server, soul_reference_server

from yuki.model_runtime import models, oauth_accounts, provider_presets

# The page a person confirms on. Desktop opens nothing else, so its address stays real.
SIGN_IN_PAGE = oauth_accounts.ISSUER
original_serve = desktop_reference_server.serve
original_begin = oauth_accounts.OAuthAccounts.begin
original_profiles = soul_reference_server.write_fake_profiles


def profiles(path, **options):
    """The main model may stand behind a subscription; a Chat Completions one may not."""
    written = original_profiles(path, **options)
    head, routes = written.read_text("utf-8").split("[routes]")
    chat = head[head.index("[profiles.main]") :].replace("main", "chat", 1)
    main = head.replace("chat_completions", "responses")
    written.write_text(f"{main}{chat}[routes]{routes}", "utf-8")
    return written


async def serve(*arguments, **options):
    async with _OpenAI() as openai:

        async def begin(self, label):
            address = await original_begin(self, label)
            openai.claims["nonce"] = parse_qs(urlsplit(address).query)["nonce"][0]
            return address.replace(openai.base, SIGN_IN_PAGE, 1)

        oauth_accounts.OAuthAccounts.begin = begin
        oauth_accounts.ISSUER = openai.base
        for module in (oauth_accounts, models, provider_presets):
            module.CHATGPT_PLAN_BASE_URL = f"{openai.base}/v1"
        await original_serve(*arguments, **options)


if __name__ == "__main__":
    soul_reference_server.write_fake_profiles = profiles
    desktop_reference_server.serve = serve
    desktop_reference_server.main()
