
import sys
from pathlib import Path
from PySide6.QtWidgets import QApplication, QDialog, QFileDialog
from ui_mainwindow import Ui_Dialog

# Initialize application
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
sys.exit(app.exec())