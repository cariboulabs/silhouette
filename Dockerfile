FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libxrender1 libxext6 libx11-6 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY simplify_step.py app.py ./
RUN useradd -m app && mkdir /data && chown app /data
USER app
ENV HOST=0.0.0.0 PORT=7860 GRADIO_TEMP_DIR=/data GRADIO_ANALYTICS_ENABLED=False
EXPOSE 7860
CMD ["python", "app.py"]
