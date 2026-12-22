import sys
from pathlib import Path

import orhelper
import jpype.imports

from PySide6.QtCore import Qt
from PySide6.QtGui import QPixmap
from PySide6.QtWidgets import (
    QApplication, QDialog, QFileDialog, QMessageBox,
    QLabel, QPushButton, QVBoxLayout, QSplitter,
    QTreeWidget, QTreeWidgetItem, QSizePolicy
)

from ui.ui import Ui_Dialog


# Build the component tree
def createTreeItem(component):
    item = QTreeWidgetItem([str(component.getName())])

    for child in component.getChildren():
        item.addChild(createTreeItem(child))

    return item


# Automatically resize the rocket drawing
class RocketPreview(QLabel):
    def __init__(self):
        super().__init__("Import an OpenRocket file")
        self.image = None
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.setSizePolicy(
            QSizePolicy.Policy.Ignored,
            QSizePolicy.Policy.Ignored
        )

    def setImage(self, data):
        image = QPixmap()

        if not image.loadFromData(data):
            raise RuntimeError("Could not load preview image.")

        self.image = image
        self.updateImage()

    def updateImage(self):
        if self.image is not None:
            self.setPixmap(self.image.scaled(
                self.size(),
                Qt.AspectRatioMode.KeepAspectRatio,
                Qt.TransformationMode.SmoothTransformation
            ))

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self.updateImage()

    def showMessage(self, message):
        self.image = None
        self.setText(message)


# Generate the 2D drawing using OpenRocket
def renderRocket(instance, rocket):
    from jpype import JProxy
    from java.awt import Dimension
    from java.awt.image import BufferedImage
    from java.io import ByteArrayOutputStream
    from javax.imageio import ImageIO
    from javax.swing import SwingUtilities

    result = {}
    width = 1200
    height = 500

    class RenderTask:
        def run(self):
            try:
                prefs = (
                    instance.openrocket_core.startup.Application
                    .getPreferences()
                )
                oldDpi = prefs.getInt("DPI", 0)

                try:
                    if oldDpi < 10:
                        prefs.putInt("DPI", 960)

                    RocketFigure = (
                        instance.openrocket_swing.gui
                        .scalefigure.RocketFigure
                    )

                    figure = RocketFigure(rocket)
                    figure.setDrawCarets(False)
                    figure.setSize(width, height)
                    figure.scaleTo(Dimension(width, height))

                    image = BufferedImage(
                        width, height, BufferedImage.TYPE_INT_ARGB
                    )

                    graphics = image.createGraphics()

                    try:
                        graphics.setClip(0, 0, width, height)
                        figure.paint(graphics)
                    finally:
                        graphics.dispose()

                    output = ByteArrayOutputStream()
                    ImageIO.write(image, "png", output)
                    result["png"] = bytes(output.toByteArray())

                finally:
                    if oldDpi < 10:
                        prefs.putInt("DPI", oldDpi)

            except Exception as error:
                result["error"] = str(error)

    task = RenderTask()

    SwingUtilities.invokeAndWait(
        JProxy("java.lang.Runnable", inst=task)
    )

    if "error" in result:
        raise RuntimeError(result["error"])

    return result["png"]


def main():
    app = QApplication(sys.argv)

    window = QDialog()
    ui = Ui_Dialog()
    ui.setupUi(window)

    window.setWindowTitle("Rocketry Lab")
    window.resize(1050, 620)

    # Make the stacked pages resize with the window
    rootLayout = QVBoxLayout(window)
    rootLayout.addWidget(ui.stackedWidget)

    ui.stackedWidget.setCurrentIndex(0)

    # Page 2 layout
    pageLayout = QVBoxLayout(ui.page_2)

    ui.fileNameLabel.setAlignment(
        Qt.AlignmentFlag.AlignCenter
    )
    pageLayout.addWidget(ui.fileNameLabel)

    # Left side — rocket structure
    tree = QTreeWidget()
    tree.setHeaderLabel("Rocket Structure")

    # Right side — rocket drawing
    preview = RocketPreview()

    splitter = QSplitter(Qt.Orientation.Horizontal)
    splitter.addWidget(tree)
    splitter.addWidget(preview)
    splitter.setSizes([250, 750])
    splitter.setStretchFactor(1, 1)

    pageLayout.addWidget(splitter, 1)

    # Back button
    backButton = QPushButton("Back")
    pageLayout.addWidget(backButton)

    backButton.clicked.connect(
        lambda: ui.stackedWidget.setCurrentIndex(0)
    )

    try:
        with orhelper.OpenRocketInstance(
            log_level="ERROR",
            jvm_args=["-Djava.awt.headless=true"]
        ) as instance:

            helper = orhelper.Helper(instance)

            def importFile():
                filePath, _ = QFileDialog.getOpenFileName(
                    window,
                    "Import OpenRocket File",
                    "",
                    "OpenRocket Files (*.ork)"
                )

                if not filePath:
                    return

                try:
                    document = helper.load_doc(filePath)
                    rocket = document.getRocket()
                    window.document = document

                    # Display structure tree
                    tree.clear()
                    tree.addTopLevelItem(
                        createTreeItem(rocket)
                    )
                    tree.expandToDepth(2)

                    # Display filename
                    ui.fileNameLabel.setText(
                        f"{Path(filePath).name}\n"
                        f"{rocket.getName()}"
                    )

                    ui.stackedWidget.setCurrentIndex(1)

                except Exception as error:
                    QMessageBox.warning(
                        window, "Import failed", str(error)
                    )
                    return

                # Display rocket drawing
                try:
                    imageData = renderRocket(instance, rocket)
                    preview.setImage(imageData)

                except Exception as error:
                    preview.showMessage(
                        f"Design preview failed\n{error}"
                    )

            ui.importButton.clicked.connect(importFile)

            window.show()
            return app.exec()

    except Exception as error:
        QMessageBox.critical(
            window, "OpenRocket error", str(error)
        )
        return 1


if __name__ == "__main__":
    sys.exit(main())