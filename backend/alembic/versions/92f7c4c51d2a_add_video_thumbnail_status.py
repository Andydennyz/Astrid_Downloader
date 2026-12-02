"""add video thumbnail generation status

Revision ID: 92f7c4c51d2a
Revises: cbd923a4d761
Create Date: 2026-12-02 00:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "92f7c4c51d2a"
down_revision = "cbd923a4d761"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "library_items",
        sa.Column("thumbnail_generation_status", sa.String(length=24), nullable=True),
    )
    op.execute(
        "UPDATE library_items "
        "SET thumbnail_generation_status = 'pending' "
        "WHERE kind = 'video'"
    )


def downgrade() -> None:
    op.drop_column("library_items", "thumbnail_generation_status")
