# HBTrans Portable Academic PDF Translation & Typesetting Server
# Default base includes CUDA 12.4 + cuDNN 9 + PyTorch + Python 3.11.
# Override for newer CUDA or CPU-only builds:
#   docker build --build-arg BASE_IMAGE=python:3.12-slim .
ARG BASE_IMAGE=pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime
FROM ${BASE_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUTF8=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HBTRANS_HOST=0.0.0.0 \
    HBTRANS_PORT=18765 \
    HBTRANS_DATA_DIR=/app/data \
    HBTRANS_ALLOW_LOCAL_PATH=false \
    HBTRANS_MAX_CONCURRENT_JOBS=1 \
    HBTRANS_MAX_UPLOAD_MB=100 \
    HBTRANS_JOB_TTL_HOURS=0 \
    HBTRANS_FONT_DIR=/usr/share/fonts \
    MINERU_MODEL_SOURCE=modelscope

# Install OpenCV/MinerU system libraries and high-quality CJK TrueType/OpenType fonts
# (AR PL UMing for Songti TTF, WenQuanYi Zen Hei for Sans TTF, Noto CJK for Typst & fallback)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        fontconfig \
        fonts-arphic-uming \
        fonts-liberation \
        fonts-noto-cjk \
        fonts-wqy-zenhei \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
    && fc-cache -fv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python dependencies first for better layer caching
COPY requirements-server.txt /app/requirements-server.txt
RUN pip install --upgrade pip && \
    pip install -r /app/requirements-server.txt

# Copy backend & translation pipeline source code
COPY pdf_translator /app/pdf_translator
COPY server /app/server
COPY run_server.py translate.py API_CONTRACT.md /app/

RUN mkdir -p /app/data /root/.mineru

VOLUME ["/app/data", "/root/.mineru"]

EXPOSE 18765

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
    CMD curl -fsS http://127.0.0.1:18765/api/v1/health || exit 1

CMD ["uvicorn", "server.app:app", "--host", "0.0.0.0", "--port", "18765"]
