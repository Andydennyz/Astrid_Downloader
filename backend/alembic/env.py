from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

from app.database.base import Base
from app.database import models  # noqa: F401
from app.core.config import settings
from app.database.connection import resolved_database_url
from app.database.migrations import sync_database_url


config = context.config
config.set_main_option(
    "sqlalchemy.url",
    sync_database_url(resolved_database_url or "sqlite:///:memory:").replace("%", "%%"),
)

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        compare_type=True,
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    database_url = config.get_main_option("sqlalchemy.url")
    connect_args = {}
    if database_url.startswith("postgresql"):
        if settings.environment.lower() in {"development", "local"}:
            connect_args["sslmode"] = "disable"
        elif settings.database_ssl_ca_file:
            connect_args.update(
                sslmode="verify-full",
                sslrootcert=settings.database_ssl_ca_file,
            )
        else:
            connect_args["sslmode"] = "require"

    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args=connect_args,
    )

    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
