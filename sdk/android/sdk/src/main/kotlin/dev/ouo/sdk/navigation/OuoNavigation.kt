package dev.ouo.sdk.navigation

import androidx.navigation.NavController
import dev.ouo.sdk.Ouo

/**
 * Screens from a Navigation controller, Compose's included. Once, where the controller is made:
 *
 * ```
 * val nav = rememberNavController()
 * LaunchedEffect(nav) { nav.trackScreens() }
 * ```
 *
 * A screen's name is its route without arguments (`product/{id}` is `product`), its label, or its
 * type for typed routes. Return null from `screenNamer` for the activity that hosts the graph.
 */
@JvmOverloads
fun NavController.trackScreens(name: ((route: String) -> String?)? = null) {
  addOnDestinationChangedListener { _, destination, _ ->
    val route = destination.route
    // A dialog destination shows over the screen it was opened from.
    if (destination.navigatorName == "dialog") return@addOnDestinationChangedListener
    val screen = when {
      route == null -> destination.label?.toString()
      name != null -> name(route)
      else -> route.substringBefore('?').split('/').filter { !it.startsWith("{") && it.isNotEmpty() }.joinToString("/").substringAfterLast('.')
    }
    if (!screen.isNullOrEmpty()) Ouo.trackScreen(screen)
  }
}
