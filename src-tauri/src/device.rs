//! Name of the current playback device. Headphone corrections only make sense on
//! the headphones they were measured on, so the window matches them by name.

#[cfg(windows)]
pub fn default_output_name() -> Option<String> {
    use windows::Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
            StructuredStorage::{PropVariantClear, PropVariantToStringAlloc},
            CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
        },
    };
    // SAFETY: every COM object is dropped before CoUninitialize, which runs only
    // when this call initialized COM; the returned string is freed after copying.
    unsafe {
        let initialized = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let name = (|| {
            let devices: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
            let store = device.OpenPropertyStore(STGM_READ).ok()?;
            let mut value = store.GetValue(&PKEY_Device_FriendlyName).ok()?;
            let text = PropVariantToStringAlloc(&value).ok();
            let name = text.and_then(|text| text.to_string().ok());
            if let Some(text) = text {
                CoTaskMemFree(Some(text.0 as *const _));
            }
            let _ = PropVariantClear(&mut value);
            name
        })();
        if initialized {
            CoUninitialize();
        }
        name.filter(|name| !name.trim().is_empty())
    }
}

#[cfg(not(windows))]
pub fn default_output_name() -> Option<String> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    /// Prints the device; machines without audio output return None.
    #[test]
    fn reading_the_output_device_does_not_fail() {
        println!("default output: {:?}", super::default_output_name());
    }
}
