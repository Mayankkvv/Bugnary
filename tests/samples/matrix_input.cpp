#include <iostream>
#include <vector>
int main() {
    int n, m;
    std::cin >> n >> m;
    std::vector<std::vector<int>> empty(0, std::vector<int>(m, 0));
    std::vector<std::vector<int>> dp(n, std::vector<int>(m));
    int i;
    std::cin >> i >> dp[i][1] >> dp[i][2];
    dp[i][2] += dp[i][1];
    std::cout << dp[i][2] << '\n';
}
