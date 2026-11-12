"""Sparse representation tests: determinism and consistency between index/query paths."""

from nexus_core.clients.qdrant_client import build_sparse_map, hash_token, tokenize_for_sparse


def test_tokenizer_deterministic():
    a = tokenize_for_sparse("Battery Charging: 48V LFP!")
    b = tokenize_for_sparse("battery charging 48v lfp")
    assert a == b


def test_hash_token_stable():
    assert hash_token("gripper") == hash_token("gripper")
    assert hash_token("gripper") != hash_token("grippers")


def test_sparse_map_frequencies():
    sparse = build_sparse_map("battery battery charger")
    ids = {hash_token("battery"), hash_token("charger")}
    assert ids.issubset(set(sparse.keys()))
    # higher weight for the repeated token
    assert sparse[hash_token("battery")] > sparse[hash_token("charger")]


def test_sparse_map_bounds():
    sparse = build_sparse_map("x " * 1000)
    assert all(0 < v < 100 for v in sparse.values())
