"""Only synthetic plugin source inside the reference server's temporary deployment."""

from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from tests.support import desktop_reference_server, soul_reference_server

from yuki.identity.db_models import CanonicalSpaceModel
from yuki_plugin_sdk.api import PLUGIN_API_VERSION

make_settings = soul_reference_server.make_settings
original_publish = desktop_reference_server.publish_artifact


def settings(database_url, **values):
    values["plugin_system_enabled"] = True
    return make_settings(database_url, **values)


async def seed(runtime, code):
    state = await original_publish(runtime, code)
    manager = runtime.admin_api.queries.plugins
    space = str(uuid4())
    now = datetime.now(UTC)
    async with runtime.database.immediate_session() as session:
        session.add(
            CanonicalSpaceModel(
                id=space, name="Fixture", created_at=now, updated_at=now
            )
        )
    for identity, name in (
        ("desktop.config", "Offline settings"),
        ("desktop.empty", "No schema"),
    ):
        directory = Path("plugins") / identity
        directory.mkdir(parents=True)
        (directory / "plugin.toml").write_text(
            f"""
id = "{identity}"
name = "{name}"
description = "Synthetic configuration for headless Desktop"
version = "1.0.0"
entrypoint = "definition:Fixture"
plugin_api = "{PLUGIN_API_VERSION}"
yuki_requires = ">=3.8"
permissions = ["plugin.config.read"]
""",
            encoding="utf8",
        )
        registration = (
            "registrar.register_config_schema(Settings)"
            if identity == "desktop.config"
            else "pass"
        )
        (directory / "definition.py").write_text(
            f"""
from pydantic import BaseModel, ConfigDict, Field

class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    greeting: str = Field("hello", min_length=1)
    days: int = 3
    options: dict[str, bool] = {{"quiet": True}}

class Fixture:
    async def register(self, registrar):
        {registration}

    async def start(self, context):
        raise AssertionError("Desktop must not start the fixture")

    async def stop(self):
        pass
""",
            encoding="utf8",
        )
    operator = str(uuid4())
    await manager.discover()
    for identity in ("desktop.config", "desktop.empty"):
        await manager.approve(identity, actor_user_id=operator)
    await manager.disable("desktop.config", actor_user_id=operator)
    assert manager.configuration_schema("desktop.config")
    return {**state, "plugin_space_id": space}


if __name__ == "__main__":
    soul_reference_server.make_settings = settings
    desktop_reference_server.publish_artifact = seed
    desktop_reference_server.main()
