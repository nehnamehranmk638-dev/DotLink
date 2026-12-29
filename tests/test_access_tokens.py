from datetime import timedelta
from secrets import token_hex

import pytest
from fastapi import HTTPException

from app.config import settings
from app.deps import create_access_token, decode_access_token


def test_reject_expired_and_unverifiable_sessions(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_JWT_SECRET", token_hex(32))
    parent = {"sub": "test-parent"}
    expired = create_access_token(parent, timedelta(minutes=-1))
    with pytest.raises(HTTPException) as error:
        decode_access_token(expired)
    assert error.value.status_code == 401

    current = create_access_token(parent)
    assert decode_access_token(current)["sub"] == parent["sub"]
    monkeypatch.setattr(settings, "SUPABASE_JWT_SECRET", token_hex(32))
    with pytest.raises(HTTPException) as error:
        decode_access_token(current)
    assert error.value.status_code == 401
