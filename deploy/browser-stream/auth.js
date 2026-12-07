async function check(request) {
    const status = await request.subrequest('/_hermes_auth_status');
    if (status.status !== 200) {
        request.return(503);
        return;
    }
    const session = JSON.parse(status.responseText);
    request.return(session.auth_enabled === true && session.logged_in === true ? 204 : 401);
}

export default {check};
