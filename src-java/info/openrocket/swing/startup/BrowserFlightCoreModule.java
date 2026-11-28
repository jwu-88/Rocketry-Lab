package info.openrocket.swing.startup;

import com.google.inject.AbstractModule;
import com.google.inject.TypeLiteral;
import info.openrocket.core.formatting.MotorConfigurationSubstitutor;
import info.openrocket.core.formatting.RocketSubstitutor;

import java.util.Collections;
import java.util.Set;

/** Browser-specific bindings used by the OpenRocket flight worker. */
public final class BrowserFlightCoreModule extends AbstractModule {
    @Override
    protected void configure() {
        MotorConfigurationSubstitutor substitutor = new MotorConfigurationSubstitutor();
        requestInjection(substitutor);
        bind(new TypeLiteral<Set<RocketSubstitutor>>() {})
                .toInstance(Collections.singleton(substitutor));
    }
}
