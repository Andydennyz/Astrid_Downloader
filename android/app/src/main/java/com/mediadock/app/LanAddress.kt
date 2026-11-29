package com.mediadock.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.NetworkInterface
import android.net.LinkProperties
import java.net.Inet4Address
import java.net.InetAddress

internal object LanAddress {
    fun getIpv4(context: Context): String? {
        val connectivity =
            context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val activeNetwork = connectivity?.activeNetwork
        val capabilities = activeNetwork?.let { connectivity?.getNetworkCapabilities(it) }
        val activeAddresses = activeNetwork
            ?.let { connectivity?.getLinkProperties(it) }
            ?.ipv4Addresses()
            .orEmpty()

        if (capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true ||
            capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true
        ) {
            activeAddresses.firstOrNull { it.isSiteLocalAddress }?.let {
                return it.hostAddress
            }
        }

        val interfaces = NetworkInterface.getNetworkInterfaces()
        val interfaceAddresses = mutableListOf<Pair<Int, Inet4Address>>()
        while (interfaces.hasMoreElements()) {
            val networkInterface = interfaces.nextElement()
            if (!networkInterface.isUp || networkInterface.isLoopback) continue
            val preference = if (listOf("wlan", "wifi", "ap", "eth", "en")
                    .any { networkInterface.name.startsWith(it, ignoreCase = true) }
            ) {
                0
            } else {
                1
            }
            val addresses = networkInterface.inetAddresses
            while (addresses.hasMoreElements()) {
                val address = addresses.nextElement()
                if (address is Inet4Address && address.isSiteLocalAddress &&
                    !address.isLoopbackAddress
                ) {
                    interfaceAddresses.add(preference to address)
                }
            }
        }

        return interfaceAddresses
            .sortedBy { it.first }
            .firstOrNull()
            ?.second
            ?.hostAddress
            ?: activeAddresses.firstOrNull { it.isSiteLocalAddress }?.hostAddress
    }

    private fun LinkProperties.ipv4Addresses(): List<InetAddress> =
        linkAddresses.map { it.address }.filterIsInstance<Inet4Address>()
            .filterNot { it.isLoopbackAddress }
}
