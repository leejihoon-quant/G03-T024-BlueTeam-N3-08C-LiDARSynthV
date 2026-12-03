# TransFusion-L pre-label server (OpenPCDet) for Docker Desktop with an NVIDIA GPU.
#   docker build -t lidarsynthv-prelabel .
#   docker run --gpus all -p 127.0.0.1:8765:8765 -v "${PWD}/checkpoints:/checkpoints:ro" lidarsynthv-prelabel
FROM pytorch/pytorch:2.1.2-cuda11.8-cudnn8-devel

ARG OPENPCDET_COMMIT=233f849829b6ac19afb8af8837a0246890908755

RUN apt-get update \
 && apt-get install -y --no-install-recommends git build-essential libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

# numpy < 1.24: OpenPCDet still uses aliases such as np.int
RUN pip install --no-cache-dir \
      "numpy==1.23.5" spconv-cu118==2.3.8 llvmlite numba tensorboardX easydict pyyaml \
      "scikit-image<0.23" tqdm SharedArray "opencv-python-headless<4.9" pyquaternion \
      "kornia==0.6.12" "av2==0.2.1" "fastapi>=0.110" "uvicorn>=0.29" \
 && pip install --no-cache-dir torch-scatter -f https://data.pyg.org/whl/torch-2.1.2+cu118.html

RUN git clone https://github.com/open-mmlab/OpenPCDet.git /opt/OpenPCDet \
 && git -C /opt/OpenPCDet checkout ${OPENPCDET_COMMIT}

# No GPU is visible during `docker build`, so name the target arch (8.6 = RTX 30xx) explicitly
WORKDIR /opt/OpenPCDet
RUN FORCE_CUDA=1 TORCH_CUDA_ARCH_LIST="8.6" python setup.py develop

COPY transfusion_server.py /app/transfusion_server.py

EXPOSE 8765
ENTRYPOINT ["python", "/app/transfusion_server.py", "--pcdet-root", "/opt/OpenPCDet", \
            "--ckpt", "/checkpoints/cbgs_transfusion_lidar.pth", "--host", "0.0.0.0", "--port", "8765"]
