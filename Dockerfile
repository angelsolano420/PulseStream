FROM python:3.11-slim

ENV HOST=0.0.0.0
ENV PYTHONUNBUFFERED=1

COPY --from=denoland/deno:bin /deno /usr/local/bin/deno

RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000
CMD ["python", "server.py"]