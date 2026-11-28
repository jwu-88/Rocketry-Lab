package info.openrocket.swing.startup;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.inject.Guice;
import com.google.inject.Injector;
import info.openrocket.core.database.motor.MotorDatabase;
import info.openrocket.core.document.OpenRocketDocument;
import info.openrocket.core.document.Simulation;
import info.openrocket.core.file.GeneralRocketLoader;
import info.openrocket.core.models.wind.MultiLevelPinkNoiseWindModel;
import info.openrocket.core.models.wind.WindModel;
import info.openrocket.core.models.wind.WindModelType;
import info.openrocket.core.simulation.FlightData;
import info.openrocket.core.simulation.FlightDataBranch;
import info.openrocket.core.simulation.FlightDataType;
import info.openrocket.core.simulation.FlightEvent;
import info.openrocket.core.simulation.SimulationOptions;
import info.openrocket.core.simulation.SimulationStatus;
import info.openrocket.core.simulation.listeners.AbstractSimulationListener;
import info.openrocket.core.startup.Application;
import info.openrocket.core.startup.CoreModule;

import java.io.File;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.OpenOption;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Browser entry point that runs the saved OpenRocket simulation with launch weather. */
public final class BrowserFlightSimulation {
    private static final Gson GSON = new Gson();

    public static native void browserProgress(String message);
    public static native void browserResult(String json);

    private BrowserFlightSimulation() {}

    public static void main(String[] args) throws Exception {
        if (args.length != 4) {
            throw new IllegalArgumentException("Expected design path, weather path, result path, and progress path");
        }

        Path progressPath = Path.of(args[3]);
        Map<String, Object> result = new LinkedHashMap<>();
        String phase = "initializing OpenRocket";
        try {
            System.setProperty("openrocket.browser", "true");
            phase = "initializing OpenRocket";
            if (Application.getInjector() == null) initializeOpenRocket(progressPath);

            phase = "loading motor data";
            writeProgress(progressPath, "Loading motor data…");
            Application.getInjector().getInstance(MotorDatabase.class);

            phase = "loading the rocket design";
            writeProgress(progressPath, "Loading rocket design…");
            JsonObject weather = JsonParser.parseString(Files.readString(Path.of(args[1]))).getAsJsonObject();
            OpenRocketDocument document = new GeneralRocketLoader(new File(args[0])).load();
            writeProgress(progressPath, "Rocket design loaded…");
            if (document.getSimulations().isEmpty()) {
                throw new IllegalStateException("This design has no saved flight simulation. Add a motor and simulation in Rocket workspace first.");
            }

            phase = "preparing the saved simulation";
            writeProgress(progressPath, "Preparing saved simulation…");
            Simulation simulation = document.getSimulations().get(0);
            phase = "applying launch conditions";
            writeProgress(progressPath, "Applying launch conditions…");
            applyWeather(simulation.getOptions(), weather);

            phase = "running the flight calculation";
            writeProgress(progressPath, "Simulating flight with OpenRocket…");
            simulation.simulate(new AbstractSimulationListener() {
                private int reportedSecond = -1;

                @Override
                public void postStep(SimulationStatus status) {
                    int second = (int) status.getSimulationTime();
                    if (second > reportedSecond) {
                        reportedSecond = second;
                        reportBrowserProgress("Simulating flight… " + second + " s");
                        Thread.yield();
                    }
                }
            });

            phase = "reading flight results";
            writeProgress(progressPath, "Preparing flight results…");
            FlightData flightData = simulation.getSimulatedData();
            if (flightData == null || flightData.getBranchCount() == 0) {
                throw new IllegalStateException("OpenRocket did not produce flight data for this design.");
            }

            FlightDataBranch branch = flightData.getBranch(0);
            List<Double> times = branch.get(FlightDataType.TYPE_TIME);
            List<Double> altitudes = branch.get(FlightDataType.TYPE_ALTITUDE);
            FlightEvent apogee = branch.getFirstEvent(FlightEvent.Type.APOGEE);
            Optional<FlightEvent> deploymentAfterApogee = branch.getEvents().stream()
                    .filter(event -> event.getType() == FlightEvent.Type.EJECTION_CHARGE)
                    .filter(event -> apogee == null || event.getTime() >= apogee.getTime())
                    .findFirst();
            FlightEvent ejection = deploymentAfterApogee.orElseGet(() -> branch.getFirstEvent(FlightEvent.Type.EJECTION_CHARGE));
            double apogeeTime = apogee == null ? timeAtMaximum(times, altitudes) : apogee.getTime();

            result.put("rocket", document.getRocket().getName());
            result.put("simulation", simulation.getName());
            result.put("apogeeM", flightData.getMaxAltitude());
            result.put("apogeeTimeS", apogeeTime);
            result.put("maxVelocityMps", flightData.getMaxVelocity());
            result.put("maxAccelerationMps2", flightData.getMaxAcceleration());
            result.put("flightTimeS", last(times));
            result.put("ejectionTimeS", ejection == null ? null : ejection.getTime());
            result.put("ejectionAltitudeM", ejection == null ? null : interpolate(times, altitudes, ejection.getTime()));
            result.put("ejectionAfterApogeeS", ejection == null ? null : ejection.getTime() - apogeeTime);
            result.put("time", times);
            result.put("altitude", altitudes);
            result.put("velocity", branch.get(FlightDataType.TYPE_VELOCITY_TOTAL));
            result.put("events", branch.getEvents().stream().map(FlightEvent::toString).toList());
            result.put("warnings", flightData.getWarningSet().toString());
            result.put("hasErrors", simulation.hasErrors());
            result.put("conditions", resultConditions(weather));
        } catch (Throwable error) {
            result.clear();
            StringWriter stack = new StringWriter();
            error.printStackTrace(new PrintWriter(stack));
            result.put("error", error.getMessage() != null ? error.getMessage() : error.getClass().getSimpleName());
            result.put("errorType", error.getClass().getName());
            result.put("phase", phase);
            result.put("stack", stack.toString());
        }

        String json = GSON.toJson(result);
        Files.writeString(Path.of(args[2]), json, new OpenOption[0]);
        try {
            browserResult(json);
        } catch (UnsatisfiedLinkError ignored) {
            // The browser callback is unavailable in native JVM verification.
        }
        writeProgress(progressPath, "Flight results ready");
    }

    private static void initializeOpenRocket(Path progressPath) throws Exception {
        writeProgress(progressPath, "Preparing OpenRocket services…");
        CoreModule coreModule = new CoreModule();
        writeProgress(progressPath, "Binding OpenRocket services…");
        long bindingStartedAt = System.nanoTime();
        // Browser workers have no desktop preferences store; avoid that host-specific lookup.
        System.setProperty("openrocket.debug.prefs", "true");
        Injector injector = Guice.createInjector(coreModule, new BrowserFlightCoreModule());
        long bindingMillis = (System.nanoTime() - bindingStartedAt) / 1_000_000;
        writeProgress(progressPath, "OpenRocket services ready in " + bindingMillis + " ms…");
        Application.setInjector(injector);
        writeProgress(progressPath, "Loading OpenRocket databases…");

        String previousBypass = System.getProperty("openrocket.bypass.presets");
        try {
            System.setProperty("openrocket.bypass.presets", "true");
            coreModule.startLoader();
        } finally {
            if (previousBypass == null) System.clearProperty("openrocket.bypass.presets");
            else System.setProperty("openrocket.bypass.presets", previousBypass);
        }
    }

    private static Map<String, Object> resultConditions(JsonObject weather) {
        Map<String, Object> conditions = new LinkedHashMap<>();
        for (String key : List.of("latitude", "longitude", "temperatureC", "pressureHpa", "humidityPercent", "wind10Mps", "wind80Mps", "wind120Mps", "windDirectionDeg", "site", "validTime")) {
            if (weather.has(key) && !weather.get(key).isJsonNull()) conditions.put(key, weather.get(key).getAsJsonPrimitive().isNumber() ? weather.get(key).getAsDouble() : weather.get(key).getAsString());
        }
        conditions.put("altitudeM", number(weather, "elevationM"));
        conditions.put("wind10DirectionDeg", numberOr(weather, "wind10DirectionDeg", number(weather, "windDirectionDeg")));
        conditions.put("wind80DirectionDeg", numberOr(weather, "wind80DirectionDeg", number(weather, "windDirectionDeg")));
        conditions.put("wind120DirectionDeg", numberOr(weather, "wind120DirectionDeg", number(weather, "windDirectionDeg")));
        conditions.put("windProfile", "multi-level · 10/80/120 m AGL");
        return conditions;
    }

    private static void applyWeather(SimulationOptions options, JsonObject weather) {
        options.setLaunchLatitude(number(weather, "latitude"));
        options.setLaunchLongitude(number(weather, "longitude"));
        options.setLaunchAltitude(number(weather, "elevationM"));
        options.setISAAtmosphere(false);
        options.setLaunchTemperature(number(weather, "temperatureC") + 273.15);
        options.setLaunchPressure(number(weather, "pressureHpa") * 100.0);
        options.setLaunchRelativeHumidity(number(weather, "humidityPercent") / 100.0);
        options.setLaunchIntoWind(false);
        options.setWindModelType(WindModelType.MULTI_LEVEL);

        MultiLevelPinkNoiseWindModel wind = options.getMultiLevelWindModel();
        wind.clearLevels();
        wind.setAltitudeReference(WindModel.AltitudeReference.AGL);
        wind.addWindLevel(10.0, number(weather, "wind10Mps"), windTravelDirection(weather, "wind10DirectionDeg"));
        wind.addWindLevel(80.0, number(weather, "wind80Mps"), windTravelDirection(weather, "wind80DirectionDeg"));
        wind.addWindLevel(120.0, number(weather, "wind120Mps"), windTravelDirection(weather, "wind120DirectionDeg"));
        wind.sortLevels();
    }

    private static double windTravelDirection(JsonObject weather, String key) {
        double fromDegrees = numberOr(weather, key, number(weather, "windDirectionDeg"));
        return Math.toRadians((fromDegrees + 180.0) % 360.0);
    }

    private static double number(JsonObject object, String key) {
        if (!object.has(key) || object.get(key).isJsonNull()) throw new IllegalArgumentException("Missing launch condition: " + key);
        return object.get(key).getAsDouble();
    }

    private static double numberOr(JsonObject object, String key, double fallback) {
        return object.has(key) && !object.get(key).isJsonNull() ? object.get(key).getAsDouble() : fallback;
    }

    private static double last(List<? extends Number> values) {
        return values == null || values.isEmpty() ? 0.0 : values.get(values.size() - 1).doubleValue();
    }

    private static double timeAtMaximum(List<Double> times, List<Double> altitudes) {
        if (times == null || altitudes == null || times.isEmpty() || altitudes.isEmpty()) return 0.0;
        int count = Math.min(times.size(), altitudes.size());
        int maximumIndex = 0;
        for (int i = 1; i < count; i++) if (altitudes.get(i) > altitudes.get(maximumIndex)) maximumIndex = i;
        return times.get(maximumIndex);
    }

    private static double interpolate(List<Double> times, List<Double> values, double target) {
        if (times == null || values == null || times.isEmpty() || values.isEmpty()) return Double.NaN;
        int count = Math.min(times.size(), values.size());
        if (target <= times.get(0)) return values.get(0);
        for (int next = 1; next < count; next++) {
            double t1 = times.get(next);
            if (target > t1) continue;
            double t0 = times.get(next - 1);
            double v0 = values.get(next - 1);
            double v1 = values.get(next);
            if (t1 <= t0) return v1;
            double ratio = (target - t0) / (t1 - t0);
            return v0 + ratio * (v1 - v0);
        }
        return values.get(count - 1);
    }

    private static void writeProgress(Path path, String message) {
        try {
            Files.writeString(path, message, new OpenOption[0]);
        } catch (Exception ignored) {
            // Progress text is optional; the browser callback remains available.
        }
        reportBrowserProgress(message);
    }

    private static void reportBrowserProgress(String message) {
        try {
            browserProgress(message);
        } catch (UnsatisfiedLinkError ignored) {
            // Native JVM verification has no browser progress callback.
        }
    }
}
