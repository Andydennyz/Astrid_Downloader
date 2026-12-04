
FROM python:3.13-slim-trixie

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATABASE_SSL_CA_FILE=/app/certs/prod-ca-2021.crt

WORKDIR /app

# Install system dependencies
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates \
       ffmpeg \
       nodejs \
       gosu \
    && rm -rf /var/lib/apt/lists/*

# Copy and install Python dependencies
COPY requirements.txt ./

RUN pip install --no-cache-dir -r requirements.txt

# Copy application source code
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./alembic.ini

# Create application user and required directories
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin app \
    && mkdir -p /app/storage /app/certs \
    && chown -R app:app /app

# EthioDeploy expects the application to listen on port 3000
EXPOSE 3000

# Reconstruct the Supabase database CA certificate at startup
# before launching FastAPI
CMD ["sh", "-c", "set -eu; mkdir -p /app/certs /app/storage; if [ -z \"${SUPABASE_DB_CA_CERT_B64:-}\" ]; then echo 'ERROR: SUPABASE_DB_CA_CERT_B64 is missing'; exit 1; fi; printf '%s' \"$SUPABASE_DB_CA_CERT_B64\" | base64 -d > /app/certs/prod-ca-2021.crt; test -s /app/certs/prod-ca-2021.crt; chmod 644 /app/certs/prod-ca-2021.crt; chown -R app:app /app/storage; gosu app python -m alembic upgrade head; exec gosu app uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]