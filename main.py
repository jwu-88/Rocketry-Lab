import sys
from pathlib import Path

try:
    from PySide6.QtWidgets import QApplication, QDialog, QFileDialog  # type: ignore[import-not-found]
except ImportError:
    try:
        from PyQt6.QtWidgets import QApplication, QDialog, QFileDialog  # type: ignore[import-not-found]
    except ImportError:
        raise ImportError(
            "A Qt binding is required. Install one with 'pip install PySide6' "
            "or 'pip install PyQt6'."
        )

from ui_mainwindow import Ui_Dialog
app = QApplication(sys.argv)

window = QDialog()
ui = Ui_Dialog()
ui.setupUi(window)

window.setWindowTitle("Rocketry Lab")

ui.stackedWidget.setCurrentIndex(0)

def importFile():
    filePath, _ = QFileDialog.getOpenFileName(
        window,
        "Import OpenRocket File",
        "",
        "OpenRocket Files (*.ork)"
    )

    if filePath:
        ui.fileNameLabel.setText(Path(filePath).name)
        ui.stackedWidget.setCurrentIndex(1)

ui.importButton.clicked.connect(importFile)

window.show()
if hasattr(app, "exec"):
    sys.exit(app.exec())
sys.exit(app.exec_())