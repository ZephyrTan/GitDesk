//! One generic password per normalized API endpoint in the user's macOS Keychain.
//! The secret is never passed on a command line or returned to the webview.
use crate::repo::{hash, Result};
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
};

const SERVICE: &[u8] = b"io.github.zephyrtan.gitdesk.commit-ai.v1";
const FAILURE: &str = "无法访问 GitDesk 的钥匙串项目，请检查钥匙串权限或重新填写 API Key。";
const MISSING: i32 = -25300;

#[link(name = "Security", kind = "framework")]
extern "C" {
    fn SecKeychainFindGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        len: *mut u32,
        data: *mut *mut c_void,
        item: *mut *mut c_void,
    ) -> i32;
    fn SecKeychainAddGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        len: u32,
        data: *const u8,
        item: *mut *mut c_void,
    ) -> i32;
    fn SecKeychainItemModifyAttributesAndData(
        item: *mut c_void,
        attributes: *const c_void,
        len: u32,
        data: *const u8,
    ) -> i32;
    fn SecKeychainItemFreeContent(attributes: *mut c_void, data: *mut c_void) -> i32;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(item: *const c_void);
}

pub(super) fn store(endpoint: &str, key: &str) -> Result<()> {
    let id = hash(endpoint.as_bytes());
    let mut item = null_mut();
    // SAFETY: service, account and validated key buffers live across each call.
    // Find requests a retained item reference only, never the existing password.
    let status = unsafe {
        match SecKeychainFindGenericPassword(
            null(),
            SERVICE.len() as u32,
            SERVICE.as_ptr(),
            id.len() as u32,
            id.as_ptr(),
            null_mut(),
            null_mut(),
            &mut item,
        ) {
            MISSING => SecKeychainAddGenericPassword(
                null(),
                SERVICE.len() as u32,
                SERVICE.as_ptr(),
                id.len() as u32,
                id.as_ptr(),
                key.len() as u32,
                key.as_ptr(),
                null_mut(),
            ),
            0 if !item.is_null() => {
                let result = SecKeychainItemModifyAttributesAndData(
                    item,
                    null(),
                    key.len() as u32,
                    key.as_ptr(),
                );
                CFRelease(item);
                result
            }
            _ => return Err(FAILURE.into()),
        }
    };
    if status != 0 {
        return Err(FAILURE.into());
    }
    Ok(())
}

pub(super) fn load(endpoint: &str) -> Result<String> {
    let id = hash(endpoint.as_bytes());
    let (mut len, mut data) = (0, null_mut());
    // SAFETY: Security returns len bytes on success. Copy before freeing that buffer
    // with its matching API, including on invalid UTF-8 or an unexpected size.
    unsafe {
        let status = SecKeychainFindGenericPassword(
            null(),
            SERVICE.len() as u32,
            SERVICE.as_ptr(),
            id.len() as u32,
            id.as_ptr(),
            &mut len,
            &mut data,
            null_mut(),
        );
        if status == MISSING {
            return Err("此接口还没有保存 API Key，请打开「模型」填写。".into());
        }
        if status != 0 || data.is_null() {
            return Err(FAILURE.into());
        }
        let value = if (1..=4096).contains(&len) {
            std::str::from_utf8(std::slice::from_raw_parts(data.cast::<u8>(), len as usize))
                .ok()
                .map(str::to_owned)
        } else {
            None
        };
        SecKeychainItemFreeContent(null_mut(), data);
        value.ok_or_else(|| FAILURE.to_owned())
    }
}
