"""expand media size columns for large files

Revision ID: cbd923a4d761
Revises: b6c01d7491a2
Create Date: 2026-12-01 00:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "cbd923a4d761"
down_revision = "b6c01d7491a2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("download_jobs") as batch_op:
        batch_op.alter_column(
            "downloaded_bytes",
            existing_type=sa.Integer(),
            type_=sa.BigInteger(),
            existing_nullable=False,
        )
        batch_op.alter_column(
            "total_bytes",
            existing_type=sa.Integer(),
            type_=sa.BigInteger(),
            existing_nullable=True,
        )
    with op.batch_alter_table("library_items") as batch_op:
        batch_op.alter_column(
            "size_bytes",
            existing_type=sa.Integer(),
            type_=sa.BigInteger(),
            existing_nullable=False,
        )
    with op.batch_alter_table("history_items") as batch_op:
        batch_op.alter_column(
            "size_bytes",
            existing_type=sa.Integer(),
            type_=sa.BigInteger(),
            existing_nullable=True,
        )


def downgrade() -> None:
    pass
