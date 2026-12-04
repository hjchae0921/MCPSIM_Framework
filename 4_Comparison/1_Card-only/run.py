"""Run the card-only coder with the shared framework."""
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from launch import launch

    launch("card-only")
