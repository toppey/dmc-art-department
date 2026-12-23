FROM python:3.12-slim

# Install poppler-utils (pdftoppm) for rendering multi-page PDF attachments in quotation packs
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY database.py server.py ./
COPY static ./static

ENV PYTHONUNBUFFERED=1
ENV HOST=0.0.0.0
ENV PORT=8080

EXPOSE 8080

CMD ["python3", "server.py"]
