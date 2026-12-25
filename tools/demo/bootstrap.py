"""Runs inside the demo server: installs the throwaway license, prints an admin key."""
import sys

import auth
import users
from license import resolve_verification_context, validate_license_key
from server_settings_store import set_server_license_key

validate_license_key(sys.argv[1], *resolve_verification_context())
set_server_license_key(sys.argv[1])
key = auth.create_api_key_record("Server setup")
if not users.create_user(email="setup@ridgeway.example", display_name="Server setup",
                         role="admin", auth_provider="api_key", api_key_id=key["id"]):
    raise SystemExit("could not create the setup account")
print("KEY", key["key"])
