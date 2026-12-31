import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.db import init_db, using_postgres, open_pool, close_pool
from app.routers.auth import router as auth_router
from app.routers.children import router as children_router
from app.routers.curriculum import router as curriculum_router
from app.routers.chapter_uploads import router as chapter_upload_router
from app.routers.play import router as play_router
from app.routers.adaptive import router as adaptive_router
from app.routers.dashboard import router as dashboard_router

@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    await open_pool()
    try:
        yield
    finally:
        await close_pool()

app = FastAPI(
    title="DotLink API",
    description="Agentic NCERT Learning Platform for Parents and Children",
    version="0.5.0",
    lifespan=lifespan
)

# CORS configuration - Allow local development and Render production domains
origins = [
    settings.FRONTEND_URL,
    f"https://{settings.FRONTEND_URL}" if settings.FRONTEND_URL and not settings.FRONTEND_URL.startswith("http") else "",
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://127.0.0.1:5175",
    "http://127.0.0.1:3000"
]
origins = [o for o in origins if o]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|https://.*\.onrender\.com)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include core routers
app.include_router(auth_router)
app.include_router(children_router)
app.include_router(curriculum_router)
app.include_router(chapter_upload_router)
app.include_router(play_router)
app.include_router(adaptive_router)
app.include_router(dashboard_router)

@app.get("/health", tags=["system"])
async def health_check():
    return {
        "status": "healthy",
        "service": "DotLink API",
        "database": "postgresql" if using_postgres() else "sqlite",
        "version": "0.5.0",
        "environment": settings.ENVIRONMENT
    }
